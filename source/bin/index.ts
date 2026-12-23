#!/usr/bin/env node
import "reflect-metadata"
import {Command} from "commander"
import {RaitonCommands, RaitonConfig} from "raiton/core"
import WebhooksCommandsRegistry from "./commands.registry.ts"

const cli = new Command().name("raiton-webhooks").version("0.1.0-beta.2")

try {
  await RaitonConfig.sync(process.cwd())
} catch {
  // The standalone binary remains usable outside a Raiton project.
}

const appdir = new URL("../..", import.meta.url).pathname
const harvester = new RaitonCommands(cli, appdir, process.cwd())
await harvester.harvest()
const webhooksCommand = cli.commands.find(command => command.name() === "webhooks")
if (!webhooksCommand || !webhooksCommand.commands.some(command => command.name() === "init")) {
  for (const CommandClass of WebhooksCommandsRegistry) {
    const command = new CommandClass(cli, process.cwd(), appdir)
    command.register()
  }
}
cli.parse(process.argv)
