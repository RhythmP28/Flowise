import { z } from 'zod/v3'
import { DynamicStructuredTool } from '../OpenAPIToolkit/core'
import { TOOL_ARGS_PREFIX, formatToolError } from '../../../src/agents'
import { secureFetch } from '../../../src/httpSecurity'

export const desc = `Use this to generate AI videos and images with Magic Hour (Sora 2, Veo 3.1, Kling 3.0, WAN 2.2, GPT-image, Nano Banana Pro, Flux and more)`

export const MAGIC_HOUR_API_BASE = 'https://api.magichour.ai/v1'

export const DEFAULT_POLL_INTERVAL_MS = 5000
export const DEFAULT_POLL_TIMEOUT_SECONDS = 600

export type MagicHourResolution = '480p' | '720p' | '1080p'

export interface MagicHourVideoModelSpec {
    /** Clip lengths, in seconds, that this model accepts */
    durations: number[]
    /** Highest resolution the model can produce */
    maxResolution?: MagicHourResolution
    /** Credits charged per second of output */
    creditsPerSecond: number
    /** Whether the free tier can run it */
    free?: boolean
}

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i)

export const MAGIC_HOUR_VIDEO_MODELS: Record<string, MagicHourVideoModelSpec> = {
    'wan-2.2': { durations: [...range(3, 10), 15], creditsPerSecond: 24, free: true },
    'ltx-2.3': { durations: [...range(1, 10), 15, 20, 25, 30], creditsPerSecond: 24, free: true },
    'minimax-h3': { durations: [...range(1, 10), 15, 20, 25, 30], maxResolution: '1080p', creditsPerSecond: 24, free: true },
    'seedance-1.5': { durations: range(4, 12), creditsPerSecond: 30 },
    'kling-2.6': { durations: [5, 10], creditsPerSecond: 36 },
    'kling-3.0': { durations: range(3, 15), creditsPerSecond: 48 },
    'veo3.1-lite': { durations: [4, 6, 8, 16, 24, 32, 40, 48, 56], creditsPerSecond: 48 },
    'veo3.1': { durations: [4, 6, 8, 16, 24, 32, 40, 48, 56], creditsPerSecond: 96 },
    'veo3.1-audio': { durations: [4, 6, 8, 16, 24, 32, 40, 48, 56], creditsPerSecond: 96 },
    'sora-2': { durations: [4, 8, 12, 24, 36, 48, 60], maxResolution: '720p', creditsPerSecond: 120 },
    'seedance-2.0-mini': { durations: range(4, 15), maxResolution: '720p', creditsPerSecond: 96 },
    'seedance-2.0': { durations: range(4, 15), maxResolution: '720p', creditsPerSecond: 144 },
    'seedance-2.5': { durations: range(4, 30), maxResolution: '720p', creditsPerSecond: 288 }
}

export const MAGIC_HOUR_IMAGE_MODELS = [
    'default',
    'gpt-image-2',
    'nano-banana-pro',
    'seedream-5-pro',
    'flux-2-klein',
    'z-image-turbo',
    'qwen-edit'
]

const VIDEO_MODEL_GUIDE =
    'Models (credits/sec): wan-2.2 (24, FREE, 3-10 or 15s), ltx-2.3 (24, FREE, 1-10/15/20/25/30s), minimax-h3 (24, FREE, max 1080p), ' +
    'seedance-1.5 (30, 4-12s), kling-2.6 (36, 5 or 10s), kling-3.0 (48, 3-15s), veo3.1-lite (48), veo3.1 (96), veo3.1-audio (96, with sound), ' +
    'sora-2 (120, max 720p), seedance-2.0-mini / seedance-2.0 / seedance-2.5 (max 720p). ' +
    'Pick a FREE model (wan-2.2 is a good default) unless the user asks for a specific one. Cost = credits/sec x duration. Failed jobs are refunded automatically.'

const RESOLUTION_ORDER: MagicHourResolution[] = ['480p', '720p', '1080p']

/** Nearest legal clip length for a model, or the input if the model is unknown */
export function snapDuration(modelId: string, duration: number): { duration: number; allowed?: number[] } {
    const spec = MAGIC_HOUR_VIDEO_MODELS[modelId]
    if (!spec || spec.durations.length === 0) return { duration }
    const nearest = spec.durations.reduce((best, d) => (Math.abs(d - duration) < Math.abs(best - duration) ? d : best), spec.durations[0])
    return { duration: nearest, allowed: spec.durations }
}

/** Clamps a resolution to the model's ceiling */
export function capResolution(modelId: string, resolution: MagicHourResolution): MagicHourResolution {
    const cap = MAGIC_HOUR_VIDEO_MODELS[modelId]?.maxResolution
    if (!cap) return resolution
    return RESOLUTION_ORDER.indexOf(resolution) > RESOLUTION_ORDER.indexOf(cap) ? cap : resolution
}

/** Rough credit cost so the agent can report it */
export function estimateCredits(modelId: string, durationSeconds: number): number | undefined {
    const spec = MAGIC_HOUR_VIDEO_MODELS[modelId]
    return spec ? Math.round(spec.creditsPerSecond * durationSeconds) : undefined
}

export interface MagicHourToolArgs {
    apiKey: string
    baseUrl?: string
    defaultParams?: Record<string, any>
    pollIntervalMs?: number
    pollTimeoutSeconds?: number
}

export interface MagicHourProject {
    id: string
    status: 'draft' | 'queued' | 'rendering' | 'complete' | 'error' | 'canceled' | string
    downloads?: { url: string; expires_at?: string }[]
    credits_charged?: number
    width?: number
    height?: number
    fps?: number
    error?: unknown
}

// Schemas

const resolutionSchema = z
    .enum(['480p', '720p', '1080p'])
    .optional()
    .describe('Output resolution. Higher resolutions may cost more credits.')
const aspectRatioSchema = z.enum(['16:9', '9:16', '1:1']).optional().describe('Aspect ratio of the output')

const TextToVideoSchema = z.object({
    prompt: z.string().describe('Detailed description of the video to generate: subject, action, camera movement, style'),
    model: z.string().optional().describe(`Video model id. ${VIDEO_MODEL_GUIDE}`),
    duration_seconds: z.number().optional().describe('Clip length in seconds. Snapped to the nearest length the model supports.'),
    resolution: resolutionSchema,
    aspect_ratio: aspectRatioSchema,
    audio: z.boolean().optional().describe('Generate audio alongside the video (only supported by some models, e.g. veo3.1-audio)')
})

const ImageToVideoSchema = z.object({
    image_url: z
        .string()
        .describe(
            'Public https URL of the starting image, or a data: URI / base64 image. The video animates from this frame and inherits its aspect ratio.'
        ),
    prompt: z.string().describe('Description of how the image should move / what should happen in the video'),
    model: z.string().optional().describe(`Video model id. ${VIDEO_MODEL_GUIDE}`),
    duration_seconds: z.number().optional().describe('Clip length in seconds. Snapped to the nearest length the model supports.'),
    resolution: resolutionSchema
})

const GenerateImageSchema = z.object({
    prompt: z.string().describe('Detailed description of the image to generate'),
    model: z
        .string()
        .optional()
        .describe(
            `Image model id. One of: ${MAGIC_HOUR_IMAGE_MODELS.join(
                ', '
            )}. Use "default" unless the user asks for a specific model. nano-banana-pro and gpt-image-2 are strongest for text and realism; z-image-turbo and flux-2-klein are fastest.`
        ),
    image_count: z.number().int().min(1).max(4).optional().describe('How many images to generate (1-4). Each image costs credits.'),
    aspect_ratio: aspectRatioSchema
})

// Base tool

/** DynamicStructuredTool has its own `baseUrl` field, so the Magic Hour API base travels under a distinct key */
function toolArgs(args: MagicHourToolArgs): Record<string, any> {
    const { baseUrl, ...rest } = args
    return { ...rest, apiBaseUrl: baseUrl }
}

class BaseMagicHourTool extends DynamicStructuredTool {
    protected apiKey: string = ''
    protected apiBase: string = MAGIC_HOUR_API_BASE
    protected pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS
    protected pollTimeoutSeconds: number = DEFAULT_POLL_TIMEOUT_SECONDS
    defaultParams: Record<string, any>

    constructor(args: any) {
        super(args)
        this.apiKey = args.apiKey ?? ''
        this.apiBase = (args.apiBaseUrl || MAGIC_HOUR_API_BASE).replace(/\/+$/, '')
        this.pollIntervalMs = args.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
        this.pollTimeoutSeconds = args.pollTimeoutSeconds ?? DEFAULT_POLL_TIMEOUT_SECONDS
        this.defaultParams = args.defaultParams ?? {}
    }

    protected get authHeaders(): Record<string, string> {
        return {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...this.headers
        }
    }

    protected async request<T = any>(endpoint: string, method: string = 'GET', body?: any): Promise<T> {
        const url = `${this.apiBase}/${endpoint.replace(/^\/+/, '')}`
        const response = await secureFetch(url, {
            method,
            headers: this.authHeaders,
            body: body ? JSON.stringify(body) : undefined
        })
        if (!response.ok) {
            const errorText = await response.text()
            throw new Error(`Magic Hour API Error ${response.status}: ${response.statusText} - ${errorText}`)
        }
        return (await response.json()) as T
    }

    /** Polls GET /v1/{kind}-projects/{id} every pollIntervalMs until terminal or timeout */
    protected async waitForProject(kind: 'video' | 'image', id: string): Promise<MagicHourProject> {
        const deadline = Date.now() + this.pollTimeoutSeconds * 1000
        let project = await this.request<MagicHourProject>(`${kind}-projects/${id}`)
        while (project.status !== 'complete' && project.status !== 'error' && project.status !== 'canceled') {
            if (Date.now() >= deadline) {
                throw new Error(
                    `Magic Hour ${kind} project ${id} did not finish within ${this.pollTimeoutSeconds}s (last status: ${project.status}). ` +
                        `It is still rendering; check https://magichour.ai or GET ${this.apiBase}/${kind}-projects/${id} later.`
                )
            }
            await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs))
            project = await this.request<MagicHourProject>(`${kind}-projects/${id}`)
        }
        if (project.status !== 'complete') {
            const detail =
                project.error == null
                    ? 'no detail given'
                    : typeof project.error === 'string'
                    ? project.error
                    : JSON.stringify(project.error)
            throw new Error(`Magic Hour job ${project.status}: ${detail} (credits for failed jobs are refunded automatically)`)
        }
        return project
    }

    /**
     * Resolves an image reference to something `assets.image_file_path` accepts.
     * Public https URLs are passed through; data: URIs and raw base64 are uploaded
     * via POST /v1/files/upload-urls + PUT.
     */
    protected async resolveImageFilePath(image: string): Promise<string> {
        const trimmed = image.trim()
        if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('api-assets/')) {
            return trimmed
        }

        let mime = 'image/png'
        let base64 = trimmed
        const dataUriMatch = trimmed.match(/^data:([^;,]+);base64,(.*)$/s)
        if (dataUriMatch) {
            mime = dataUriMatch[1]
            base64 = dataUriMatch[2]
        }
        const extension = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'png'
        const bytes = Buffer.from(base64, 'base64')
        if (bytes.length === 0) {
            throw new Error('image_url must be a public https URL, a data: URI, or a base64-encoded image')
        }

        const uploadUrls = await this.request<{ items: { upload_url: string; file_path: string }[] }>('files/upload-urls', 'POST', {
            items: [{ extension, type: 'image' }]
        })
        const item = uploadUrls.items?.[0]
        if (!item) throw new Error('Magic Hour did not return an upload URL')

        const putResponse = await secureFetch(item.upload_url, {
            method: 'PUT',
            headers: { 'Content-Type': mime },
            body: bytes
        })
        if (!putResponse.ok) {
            throw new Error(`Magic Hour upload failed ${putResponse.status}: ${putResponse.statusText}`)
        }
        return item.file_path
    }

    protected resolveVideoParams(params: Record<string, any>): {
        model: string
        endSeconds: number
        resolution: MagicHourResolution
        notes: string[]
    } {
        const notes: string[] = []
        const model: string = params.model || 'wan-2.2'
        const requestedDuration = Number(params.duration_seconds ?? 5)
        const snapped = snapDuration(model, requestedDuration)
        if (snapped.duration !== requestedDuration) {
            notes.push(
                `${model} does not accept ${requestedDuration}s clips; used ${snapped.duration}s (allowed: ${snapped.allowed?.join(', ')})`
            )
        }
        const requestedResolution = (params.resolution || '480p') as MagicHourResolution
        const resolution = capResolution(model, requestedResolution)
        if (resolution !== requestedResolution) {
            notes.push(`${model} tops out at ${resolution}; used that instead of ${requestedResolution}`)
        }
        return { model, endSeconds: snapped.duration, resolution, notes }
    }

    protected formatResult(result: Record<string, any>, params: Record<string, any>): string {
        return JSON.stringify(result) + TOOL_ARGS_PREFIX + JSON.stringify(params)
    }
}

// Tools

export class MagicHourTextToVideoTool extends BaseMagicHourTool {
    constructor(args: MagicHourToolArgs) {
        super({
            name: 'magic_hour_text_to_video',
            description:
                'Generate a video from a text prompt with Magic Hour. Returns JSON {project_id, status, video_url, credits_charged, model, duration_seconds, resolution}. ' +
                'Rendering takes 1-5 minutes; this tool waits for completion. ' +
                VIDEO_MODEL_GUIDE,
            schema: TextToVideoSchema,
            baseUrl: '',
            method: 'POST',
            headers: {},
            ...toolArgs(args)
        })
    }

    async _call(arg: z.infer<typeof TextToVideoSchema>): Promise<string> {
        const params = { ...this.defaultParams, ...stripUndefined(arg) }
        try {
            const { model, endSeconds, resolution, notes } = this.resolveVideoParams(params)
            const body: Record<string, any> = {
                name: `Flowise: ${String(params.prompt).slice(0, 60)}`,
                model,
                end_seconds: endSeconds,
                resolution,
                style: { prompt: params.prompt }
            }
            if (params.aspect_ratio) body.aspect_ratio = params.aspect_ratio
            if (typeof params.audio === 'boolean') body.audio = params.audio

            const submitted = await this.request<{ id: string; credits_charged?: number }>('text-to-video', 'POST', body)
            const project = await this.waitForProject('video', submitted.id)
            return this.formatResult(
                {
                    project_id: project.id,
                    status: project.status,
                    video_url: project.downloads?.[0]?.url ?? null,
                    credits_charged: project.credits_charged ?? submitted.credits_charged ?? estimateCredits(model, endSeconds) ?? null,
                    model,
                    duration_seconds: endSeconds,
                    resolution,
                    width: project.width,
                    height: project.height,
                    fps: project.fps,
                    notes: notes.length ? notes : undefined
                },
                params
            )
        } catch (error) {
            return formatToolError(`Error generating video: ${error}`, params)
        }
    }
}

export class MagicHourImageToVideoTool extends BaseMagicHourTool {
    constructor(args: MagicHourToolArgs) {
        super({
            name: 'magic_hour_image_to_video',
            description:
                'Animate a still image into a video with Magic Hour. Provide the image as a public https URL (or data: URI) plus a prompt describing the motion. ' +
                'Returns JSON {project_id, status, video_url, credits_charged, model, duration_seconds, resolution}. Waits for rendering to finish (1-5 minutes). ' +
                VIDEO_MODEL_GUIDE,
            schema: ImageToVideoSchema,
            baseUrl: '',
            method: 'POST',
            headers: {},
            ...toolArgs(args)
        })
    }

    async _call(arg: z.infer<typeof ImageToVideoSchema>): Promise<string> {
        const params = { ...this.defaultParams, ...stripUndefined(arg) }
        try {
            const { model, endSeconds, resolution, notes } = this.resolveVideoParams(params)
            const imageFilePath = await this.resolveImageFilePath(String(params.image_url))
            const body: Record<string, any> = {
                name: `Flowise: ${String(params.prompt).slice(0, 60)}`,
                model,
                end_seconds: endSeconds,
                resolution,
                style: { prompt: params.prompt },
                assets: { image_file_path: imageFilePath }
            }

            const submitted = await this.request<{ id: string; credits_charged?: number }>('image-to-video', 'POST', body)
            const project = await this.waitForProject('video', submitted.id)
            return this.formatResult(
                {
                    project_id: project.id,
                    status: project.status,
                    video_url: project.downloads?.[0]?.url ?? null,
                    credits_charged: project.credits_charged ?? submitted.credits_charged ?? estimateCredits(model, endSeconds) ?? null,
                    model,
                    duration_seconds: endSeconds,
                    resolution,
                    width: project.width,
                    height: project.height,
                    fps: project.fps,
                    notes: notes.length ? notes : undefined
                },
                params
            )
        } catch (error) {
            return formatToolError(`Error generating video from image: ${error}`, params)
        }
    }
}

export class MagicHourGenerateImageTool extends BaseMagicHourTool {
    constructor(args: MagicHourToolArgs) {
        super({
            name: 'magic_hour_generate_image',
            description:
                'Generate one or more images from a text prompt with Magic Hour. Returns JSON {project_id, status, image_urls, credits_charged, model}. ' +
                'Usually finishes in under a minute; this tool waits for completion. ' +
                `Models: ${MAGIC_HOUR_IMAGE_MODELS.join(', ')}. Use "default" unless asked otherwise.`,
            schema: GenerateImageSchema,
            baseUrl: '',
            method: 'POST',
            headers: {},
            ...toolArgs(args)
        })
    }

    async _call(arg: z.infer<typeof GenerateImageSchema>): Promise<string> {
        const params = { ...this.defaultParams, ...stripUndefined(arg) }
        try {
            const model: string = params.model || 'default'
            const imageCount = Math.min(Math.max(Number(params.image_count ?? 1), 1), 4)
            const body: Record<string, any> = {
                name: `Flowise: ${String(params.prompt).slice(0, 60)}`,
                model,
                image_count: imageCount,
                style: { prompt: params.prompt }
            }
            if (params.aspect_ratio) body.aspect_ratio = params.aspect_ratio

            const submitted = await this.request<{ id: string; credits_charged?: number }>('ai-image-generator', 'POST', body)
            const project = await this.waitForProject('image', submitted.id)
            return this.formatResult(
                {
                    project_id: project.id,
                    status: project.status,
                    image_urls: (project.downloads ?? []).map((d) => d.url),
                    credits_charged: project.credits_charged ?? submitted.credits_charged ?? null,
                    model,
                    image_count: imageCount
                },
                params
            )
        } catch (error) {
            return formatToolError(`Error generating image: ${error}`, params)
        }
    }
}

function stripUndefined(obj: Record<string, any>): Record<string, any> {
    const out: Record<string, any> = {}
    for (const [key, value] of Object.entries(obj ?? {})) {
        if (value !== undefined && value !== null && value !== '') out[key] = value
    }
    return out
}

export const MAGIC_HOUR_ACTIONS = ['textToVideo', 'imageToVideo', 'generateImage'] as const
export type MagicHourAction = (typeof MAGIC_HOUR_ACTIONS)[number]

export function createMagicHourTools(args: MagicHourToolArgs & { actions: string[] }): DynamicStructuredTool[] {
    const { actions, ...toolArgs } = args
    const tools: DynamicStructuredTool[] = []
    if (actions.includes('textToVideo')) tools.push(new MagicHourTextToVideoTool(toolArgs))
    if (actions.includes('imageToVideo')) tools.push(new MagicHourImageToVideoTool(toolArgs))
    if (actions.includes('generateImage')) tools.push(new MagicHourGenerateImageTool(toolArgs))
    return tools
}
