import { INodeParams, INodeCredential } from '../src/Interface'

class MagicHourApi implements INodeCredential {
    label: string
    name: string
    version: number
    description: string
    inputs: INodeParams[]

    constructor() {
        this.label = 'Magic Hour API'
        this.name = 'magicHourApi'
        this.version = 1.0
        this.description =
            'Get a free API key at <a target="_blank" href="https://magichour.ai/developer">magichour.ai/developer</a> (400 credits on signup + 100/day, no card required)'
        this.inputs = [
            {
                label: 'Magic Hour API Key',
                name: 'magicHourApiKey',
                type: 'password'
            }
        ]
    }
}

module.exports = { credClass: MagicHourApi }
