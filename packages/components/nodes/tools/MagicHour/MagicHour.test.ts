const { nodeClass: MagicHour_Tools } = require('./MagicHour')
import { INodeData } from '../../../src/Interface'

// Stub src/utils so the test does not pull in the full storage/cloud dependency tree
jest.mock('../../../src/utils', () => ({
    getCredentialData: jest.fn(async () => ({ magicHourApiKey: 'test-key' })),
    getCredentialParam: jest.fn((name: string, credentialData: any, nodeData: any) => nodeData.inputs?.[name] ?? credentialData?.[name]),
    convertMultiOptionsToStringArray: jest.fn((value: any) => {
        if (!value) return []
        if (Array.isArray(value)) return value
        try {
            return JSON.parse(value)
        } catch {
            return []
        }
    })
}))

function createNodeData(inputs: any): INodeData {
    return {
        id: 'magic-hour-1',
        label: 'Magic Hour',
        name: 'magicHourTool',
        type: 'MagicHour',
        icon: 'magichour.svg',
        version: 1.0,
        category: 'Tools',
        baseClasses: ['MagicHour', 'Tool'],
        credential: 'cred-1',
        inputs
    }
}

describe('MagicHour node', () => {
    let node: any

    beforeEach(() => {
        node = new MagicHour_Tools()
    })

    it('declares the magicHourApi credential', () => {
        expect(node.name).toBe('magicHourTool')
        expect(node.credential.credentialNames).toEqual(['magicHourApi'])
        expect(node.baseClasses).toContain('Tool')
    })

    it('creates all three tools by default', async () => {
        const tools = await node.init(createNodeData({}), '', {})
        expect(tools.map((t: any) => t.name)).toEqual([
            'magic_hour_text_to_video',
            'magic_hour_image_to_video',
            'magic_hour_generate_image'
        ])
    })

    it('honours the selected actions and node defaults', async () => {
        const tools = await node.init(
            createNodeData({
                actions: '["textToVideo", "generateImage"]',
                videoModel: 'kling-3.0',
                durationSeconds: 8,
                resolution: '720p',
                imageModel: 'nano-banana-pro',
                pollTimeoutSeconds: 120
            }),
            '',
            {}
        )
        expect(tools.map((t: any) => t.name)).toEqual(['magic_hour_text_to_video', 'magic_hour_generate_image'])
        expect(tools[0].defaultParams).toEqual({ model: 'kling-3.0', duration_seconds: 8, resolution: '720p' })
        expect(tools[1].defaultParams).toEqual({ model: 'nano-banana-pro' })
        expect(tools[0].pollTimeoutSeconds).toBe(120)
    })

    it('throws without an API key', async () => {
        const { getCredentialData } = require('../../../src/utils')
        getCredentialData.mockResolvedValueOnce({})
        await expect(node.init(createNodeData({}), '', {})).rejects.toThrow('Magic Hour API key is required')
    })
})
