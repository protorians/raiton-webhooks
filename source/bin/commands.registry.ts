import WebhooksCommand from "../commands/definitions.ts"

/**
 * Fallback registry used by the standalone `raiton-webhooks` binary in packaged
 * builds where the command directory cannot be scanned.
 */
export const WebhooksCommandsRegistry = [WebhooksCommand]
export default WebhooksCommandsRegistry
