import { convertMultiOptionsToStringArray, getCredentialData, getCredentialParam } from '../../../src/utils'
import { createMagicHourTools, desc, DEFAULT_POLL_TIMEOUT_SECONDS, MAGIC_HOUR_IMAGE_MODELS, MAGIC_HOUR_VIDEO_MODELS } from './core'
import type { ICommonObject, INode, INodeData, INodeParams } from '../../../src/Interface'

class MagicHour_Tools implements INode {
    label: string
    name: string
    version: number
    type: string
    icon: string
    category: string
    description: string
    baseClasses: string[]
    credential: INodeParams
    inputs: INodeParams[]

    constructor() {
        this.label = 'Magic Hour'
        this.name = 'magicHourTool'
        this.version = 1.0
        this.type = 'MagicHour'
        this.icon = 'magichour.svg'
        this.category = 'Tools'
        this.description = desc
        this.baseClasses = [this.type, 'Tool']
        this.credential = {
            label: 'Connect Credential',
            name: 'credential',
            type: 'credential',
            credentialNames: ['magicHourApi']
        }
        this.inputs = [
            {
                label: 'Actions',
                name: 'actions',
                type: 'multiOptions',
                description: 'Which Magic Hour tools to expose to the agent',
                options: [
                    {
                        label: 'Text to Video',
                        name: 'textToVideo'
                    },
                    {
                        label: 'Image to Video',
                        name: 'imageToVideo'
                    },
                    {
                        label: 'Generate Image',
                        name: 'generateImage'
                    }
                ],
                default: ['textToVideo', 'imageToVideo', 'generateImage']
            },
            {
                label: 'Default Video Model',
                name: 'videoModel',
                type: 'options',
                description:
                    'Used when the agent does not specify a model. wan-2.2, ltx-2.3 and minimax-h3 are free-tier. See https://docs.magichour.ai for the full catalogue.',
                options: Object.entries(MAGIC_HOUR_VIDEO_MODELS).map(([id, spec]) => ({
                    label: `${id} (${spec.creditsPerSecond} credits/sec${spec.free ? ', free' : ''})`,
                    name: id
                })),
                default: 'wan-2.2',
                additionalParams: true,
                optional: true
            },
            {
                label: 'Default Duration (seconds)',
                name: 'durationSeconds',
                type: 'number',
                description: 'Default clip length. Snapped to the nearest length the selected model supports.',
                default: 5,
                additionalParams: true,
                optional: true
            },
            {
                label: 'Default Resolution',
                name: 'resolution',
                type: 'options',
                options: [
                    { label: '480p', name: '480p' },
                    { label: '720p', name: '720p' },
                    { label: '1080p', name: '1080p' }
                ],
                default: '480p',
                description: 'Default video resolution. Some models cap below 1080p; the tool clamps automatically.',
                additionalParams: true,
                optional: true
            },
            {
                label: 'Default Image Model',
                name: 'imageModel',
                type: 'options',
                options: MAGIC_HOUR_IMAGE_MODELS.map((id) => ({ label: id, name: id })),
                default: 'default',
                additionalParams: true,
                optional: true
            },
            {
                label: 'Poll Timeout (seconds)',
                name: 'pollTimeoutSeconds',
                type: 'number',
                description: 'How long to wait for a render to complete before giving up. Status is polled every 5 seconds.',
                default: DEFAULT_POLL_TIMEOUT_SECONDS,
                additionalParams: true,
                optional: true
            },
            {
                label: 'API Base URL',
                name: 'baseUrl',
                type: 'string',
                description: 'Override the Magic Hour API base URL',
                default: 'https://api.magichour.ai/v1',
                additionalParams: true,
                optional: true
            }
        ]
    }

    async init(nodeData: INodeData, _: string, options: ICommonObject): Promise<any> {
        const credentialData = await getCredentialData(nodeData.credential ?? '', options)
        const apiKey = getCredentialParam('magicHourApiKey', credentialData, nodeData)
        if (!apiKey) {
            throw new Error('Magic Hour API key is required. Get one at https://magichour.ai/developer')
        }

        let actions = convertMultiOptionsToStringArray(nodeData.inputs?.actions)
        if (actions.length === 0) actions = ['textToVideo', 'imageToVideo', 'generateImage']

        const videoModel = nodeData.inputs?.videoModel as string
        const durationSeconds = nodeData.inputs?.durationSeconds
        const resolution = nodeData.inputs?.resolution as string
        const pollTimeoutSeconds = nodeData.inputs?.pollTimeoutSeconds
        const baseUrl = nodeData.inputs?.baseUrl as string

        const videoDefaults: Record<string, any> = {}
        if (videoModel) videoDefaults.model = videoModel
        if (durationSeconds !== undefined && durationSeconds !== '' && durationSeconds !== null) {
            videoDefaults.duration_seconds = Number(durationSeconds)
        }
        if (resolution) videoDefaults.resolution = resolution

        const imageModel = nodeData.inputs?.imageModel as string
        const imageDefaults: Record<string, any> = {}
        if (imageModel) imageDefaults.model = imageModel

        const commonArgs = {
            apiKey,
            baseUrl: baseUrl || undefined,
            pollTimeoutSeconds:
                pollTimeoutSeconds !== undefined && pollTimeoutSeconds !== '' && pollTimeoutSeconds !== null
                    ? Number(pollTimeoutSeconds)
                    : DEFAULT_POLL_TIMEOUT_SECONDS
        }

        // Node-level defaults apply as fallbacks only; the agent's explicit tool arguments win.
        // See `_call` in core.ts: params = { ...defaultParams, ...args }.
        return [
            ...createMagicHourTools({
                ...commonArgs,
                actions: actions.filter((a) => a === 'textToVideo' || a === 'imageToVideo'),
                defaultParams: videoDefaults
            }),
            ...createMagicHourTools({
                ...commonArgs,
                actions: actions.filter((a) => a === 'generateImage'),
                defaultParams: imageDefaults
            })
        ]
    }
}

module.exports = { nodeClass: MagicHour_Tools }
