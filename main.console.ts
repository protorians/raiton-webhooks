import {defineCli} from "raiton/core"
import WebhooksCommand from "./source/commands/definitions.ts"

export default defineCli({
  // An explicit empty packages list prevents Raiton's harvester from reading
  // the `commands` key as a package reference on this framework version.
  packages: [],
  commands: [WebhooksCommand],
})
