import { MagicHourGenerateImageTool, MagicHourImageToVideoTool, MagicHourTextToVideoTool, capResolution, snapDuration } from './core'
import { TOOL_ARGS_PREFIX } from '../../../src/agents'
import { secureFetch } from '../../../src/httpSecurity'

jest.mock('../../../src/httpSecurity', () => ({
    secureFetch: jest.fn()
}))

// src/utils and src/agents transitively load the storage/cloud dependency tree; stub only what core.ts needs
jest.mock('../../../src/utils', () => ({
    parseWithTypeConversion: jest.fn(async (schema: any, arg: any) => schema.parse(arg)),
    executeJavaScriptCode: jest.fn(),
    createCodeExecutionSandbox: jest.fn()
}))
jest.mock('../../../src/agents', () => {
    const TOOL_ARGS_PREFIX = '\n\n----FLOWISE_TOOL_ARGS----\n\n'
    return {
        TOOL_ARGS_PREFIX,
        formatToolError: (errorMessage: string, params: any) => errorMessage + TOOL_ARGS_PREFIX + JSON.stringify(params)
    }
})

const mockedFetch = secureFetch as jest.MockedFunction<typeof secureFetch>

function jsonResponse(body: any, status = 200): any {
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText: status === 200 ? 'OK' : 'Error',
        json: async () => body,
        text: async () => JSON.stringify(body)
    }
}

function parseResult(output: string): { result: any; args: any } {
    const [result, args] = output.split(TOOL_ARGS_PREFIX)
    return { result: JSON.parse(result), args: JSON.parse(args) }
}

const toolArgs = { apiKey: 'test-key', pollIntervalMs: 0, pollTimeoutSeconds: 5 }

describe('Magic Hour helpers', () => {
    it('snaps duration to the nearest supported length', () => {
        expect(snapDuration('wan-2.2', 5).duration).toBe(5)
        expect(snapDuration('wan-2.2', 12).duration).toBe(10)
        expect(snapDuration('kling-2.6', 7).duration).toBe(5)
        expect(snapDuration('unknown-model', 42)).toEqual({ duration: 42 })
    })

    it('caps resolution to the model ceiling', () => {
        expect(capResolution('sora-2', '1080p')).toBe('720p')
        expect(capResolution('wan-2.2', '1080p')).toBe('1080p')
    })
})

describe('MagicHourTextToVideoTool', () => {
    beforeEach(() => mockedFetch.mockReset())

    it('submits the job, polls until complete and returns the video url', async () => {
        mockedFetch
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_1', credits_charged: 120 }))
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_1', status: 'queued' }))
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_1', status: 'rendering' }))
            .mockResolvedValueOnce(
                jsonResponse({
                    id: 'vid_1',
                    status: 'complete',
                    credits_charged: 120,
                    width: 854,
                    height: 480,
                    fps: 24,
                    downloads: [{ url: 'https://cdn.magichour.ai/vid_1.mp4', expires_at: '2030-01-01T00:00:00Z' }]
                })
            )

        const tool = new MagicHourTextToVideoTool(toolArgs)
        const output = await tool._call({ prompt: 'a fox running through snow', aspect_ratio: '16:9' })
        const { result, args } = parseResult(output)

        expect(result).toMatchObject({
            project_id: 'vid_1',
            status: 'complete',
            video_url: 'https://cdn.magichour.ai/vid_1.mp4',
            credits_charged: 120,
            model: 'wan-2.2',
            duration_seconds: 5,
            resolution: '480p'
        })
        expect(args.prompt).toBe('a fox running through snow')

        const [submitUrl, submitInit] = mockedFetch.mock.calls[0]
        expect(submitUrl).toBe('https://api.magichour.ai/v1/text-to-video')
        expect(submitInit?.method).toBe('POST')
        expect((submitInit?.headers as any).Authorization).toBe('Bearer test-key')
        expect(JSON.parse(submitInit?.body as string)).toMatchObject({
            model: 'wan-2.2',
            end_seconds: 5,
            resolution: '480p',
            aspect_ratio: '16:9',
            style: { prompt: 'a fox running through snow' }
        })
        expect(mockedFetch.mock.calls[1][0]).toBe('https://api.magichour.ai/v1/video-projects/vid_1')
        expect(mockedFetch).toHaveBeenCalledTimes(4)
    })

    it('applies node defaults but lets explicit tool arguments win', async () => {
        mockedFetch
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_2' }))
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_2', status: 'complete', downloads: [{ url: 'https://x/v.mp4' }] }))

        const tool = new MagicHourTextToVideoTool({
            ...toolArgs,
            defaultParams: { model: 'sora-2', duration_seconds: 8, resolution: '1080p' }
        })
        const { result } = parseResult(await tool._call({ prompt: 'p', duration_seconds: 12 }))

        expect(result.model).toBe('sora-2')
        expect(result.duration_seconds).toBe(12)
        // sora-2 caps at 720p
        expect(result.resolution).toBe('720p')
        expect(result.notes).toEqual(expect.arrayContaining([expect.stringContaining('tops out at 720p')]))
    })

    it('returns a formatted error when the job fails', async () => {
        mockedFetch
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_3' }))
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_3', status: 'error', error: { message: 'content policy' } }))

        const tool = new MagicHourTextToVideoTool(toolArgs)
        const output = await tool._call({ prompt: 'p' })
        expect(output).toContain('Error generating video')
        expect(output).toContain('content policy')
        expect(output).toContain('refunded')
    })

    it('returns a formatted error on a non-2xx submit response', async () => {
        mockedFetch.mockResolvedValueOnce(jsonResponse({ message: 'Unauthorized' }, 401))
        const tool = new MagicHourTextToVideoTool(toolArgs)
        const output = await tool._call({ prompt: 'p' })
        expect(output).toContain('Magic Hour API Error 401')
    })

    it('gives up after the poll timeout', async () => {
        mockedFetch
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_4' }))
            .mockResolvedValue(jsonResponse({ id: 'vid_4', status: 'rendering' }))
        const tool = new MagicHourTextToVideoTool({ ...toolArgs, pollTimeoutSeconds: 0 })
        const output = await tool._call({ prompt: 'p' })
        expect(output).toContain('did not finish within 0s')
    })
})

describe('MagicHourImageToVideoTool', () => {
    beforeEach(() => mockedFetch.mockReset())

    it('passes a public https image url straight through as image_file_path', async () => {
        mockedFetch
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_5' }))
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_5', status: 'complete', downloads: [{ url: 'https://x/v.mp4' }] }))

        const tool = new MagicHourImageToVideoTool(toolArgs)
        const { result } = parseResult(await tool._call({ image_url: 'https://example.com/cat.png', prompt: 'the cat blinks' }))

        expect(result.video_url).toBe('https://x/v.mp4')
        const [url, init] = mockedFetch.mock.calls[0]
        expect(url).toBe('https://api.magichour.ai/v1/image-to-video')
        expect(JSON.parse(init?.body as string)).toMatchObject({
            assets: { image_file_path: 'https://example.com/cat.png' },
            style: { prompt: 'the cat blinks' }
        })
    })

    it('uploads data URIs via upload-urls before submitting', async () => {
        mockedFetch
            .mockResolvedValueOnce(
                jsonResponse({ items: [{ upload_url: 'https://upload.example/put', file_path: 'api-assets/id/img.png' }] })
            )
            .mockResolvedValueOnce(jsonResponse({}))
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_6' }))
            .mockResolvedValueOnce(jsonResponse({ id: 'vid_6', status: 'complete', downloads: [{ url: 'https://x/v.mp4' }] }))

        const tool = new MagicHourImageToVideoTool(toolArgs)
        const dataUri = 'data:image/png;base64,' + Buffer.from('fake-png').toString('base64')
        const { result } = parseResult(await tool._call({ image_url: dataUri, prompt: 'zoom in' }))

        expect(result.project_id).toBe('vid_6')
        expect(mockedFetch.mock.calls[0][0]).toBe('https://api.magichour.ai/v1/files/upload-urls')
        expect(mockedFetch.mock.calls[1][0]).toBe('https://upload.example/put')
        expect(mockedFetch.mock.calls[1][1]?.method).toBe('PUT')
        expect(JSON.parse(mockedFetch.mock.calls[2][1]?.body as string).assets).toEqual({ image_file_path: 'api-assets/id/img.png' })
    })
})

describe('MagicHourGenerateImageTool', () => {
    beforeEach(() => mockedFetch.mockReset())

    it('returns all image urls', async () => {
        mockedFetch.mockResolvedValueOnce(jsonResponse({ id: 'img_1', credits_charged: 10 })).mockResolvedValueOnce(
            jsonResponse({
                id: 'img_1',
                status: 'complete',
                credits_charged: 10,
                downloads: [{ url: 'https://x/1.png' }, { url: 'https://x/2.png' }]
            })
        )

        const tool = new MagicHourGenerateImageTool({ ...toolArgs, defaultParams: { model: 'flux-2-klein' } })
        const { result } = parseResult(await tool._call({ prompt: 'a lighthouse at dusk', image_count: 2, aspect_ratio: '1:1' }))

        expect(result).toMatchObject({
            project_id: 'img_1',
            status: 'complete',
            image_urls: ['https://x/1.png', 'https://x/2.png'],
            credits_charged: 10,
            model: 'flux-2-klein',
            image_count: 2
        })
        const [url, init] = mockedFetch.mock.calls[0]
        expect(url).toBe('https://api.magichour.ai/v1/ai-image-generator')
        expect(JSON.parse(init?.body as string)).toMatchObject({
            model: 'flux-2-klein',
            image_count: 2,
            aspect_ratio: '1:1',
            style: { prompt: 'a lighthouse at dusk' }
        })
        expect(mockedFetch.mock.calls[1][0]).toBe('https://api.magichour.ai/v1/image-projects/img_1')
    })
})
