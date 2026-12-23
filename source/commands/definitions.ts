import {RaitonCommand} from "raiton/core"
import type {Command} from "commander"
import {WebhooksCliService, type CliResult} from "../cli/service.ts"

function emit(result: CliResult, options: Record<string, any> = {}): void {
  if (result.data !== undefined) {
    if (options.json || options.ci) {
      process.stdout.write(JSON.stringify({
        code: result.code,
        ...((result.data && typeof result.data === "object") ? result.data as object : {result: result.data}),
      }) + "\n")
    } else if (result.message) {
      process.stdout.write(`${result.message}\n`)
    } else if (typeof result.data === "string") {
      process.stdout.write(`${result.data}\n`)
    } else {
      process.stdout.write(JSON.stringify(result.data, null, 2) + "\n")
    }
  } else if (result.message) {
    if (options.json || options.ci) process.stdout.write(JSON.stringify({code: result.code, message: result.message}) + "\n")
    else process.stdout.write(`${result.message}\n`)
  }
  process.exitCode = result.code
}

export abstract class WebhooksDomainCommand extends RaitonCommand {
  protected readonly service: WebhooksCliService

  constructor(cli: Command, workdir: string, appdir = "") {
    super(cli, workdir, appdir)
    this.service = new WebhooksCliService(workdir)
  }

  protected get webhooksParent(): Command {
    const existing = this.cli.commands.find(command => command.name() === "webhooks")
    if (existing) return existing
    return this.cli
      .command("webhooks")
      .description("Webhooks sortants : endpoints, abonnements, signature, livraison, replay et logs (@raiton/webhooks)")
  }

  protected options(command: any): Record<string, any> {
    if (command && typeof command.opts === "function") return command.opts()
    return command && typeof command === "object" ? command : {}
  }

  protected async done(result: CliResult | Promise<CliResult>, options: Record<string, any> = {}): Promise<void> {
    emit(await result, options)
  }
}

export class InitCommand extends WebhooksDomainCommand {
  readonly name = "init"
  readonly description = "Configure @raiton/webhooks dans une application Raiton"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("init")
      .description(this.description)
      .option("--yes", "Mode non interactif")
      .option("--capabilities <liste>", "Capacités séparées par des virgules (foundation, endpoints, subscriptions, signing, delivery, replay, logs)")
      .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
      .option("--dialect <dialect>", "postgres, mysql, sqlite")
      .option("--directory <directory>", "Répertoire de persistance")
      .option("--multi-tenant", "Active le mode multi-tenant")
      .option("--with-persistence", "Génère les artefacts de persistance")
      .option("--dry-run", "Aucune écriture")
      .option("--force", "Remplace la configuration existante")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.init(this.options(command)), this.options(command)))
  }
}

export class EndpointCommand extends WebhooksDomainCommand {
  readonly name = "endpoint"
  readonly description = "Crée, vérifie, désactive ou liste un endpoint de webhook"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("endpoint")
      .description(this.description)
      .option("--action <action>", "create, verify, disable, get ou list")
      .option("--id <id>", "Identifiant de l'endpoint")
      .option("--url <url>", "URL cible HTTPS publique")
      .option("--owner <owner>", "Propriétaire de l'endpoint")
      .option("--description <description>", "Description")
      .option("--status <status>", "Filtre ou statut (pending, active, disabled)")
      .option("--dry-run", "Simulation sans écriture")
      .option("--confirm", "Confirmation des opérations destructrices")
      .option("--yes", "Alias de --confirm")
      .option("--force", "Alias de --confirm ou remplacement")
      .option("--actor-id <acteur>", "Acteur")
      .option("--tenant-id <tenant>", "Tenant")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.endpoint(this.options(command)), this.options(command)))
  }
}

export class ReplayCommand extends WebhooksDomainCommand {
  readonly name = "replay"
  readonly description = "Rejoue une livraison ou une plage d'événements avec garde"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("replay")
      .description(this.description)
      .option("--delivery <id>", "Livraison à rejouer")
      .option("--from <iso>", "Début de plage ISO")
      .option("--to <iso>", "Fin de plage ISO")
      .option("--event-type <type>", "Filtre de type d'événement")
      .option("--endpoint <id>", "Filtre d'endpoint")
      .option("--confirm", "Confirmation explicite du rejeu")
      .option("--yes", "Alias de --confirm")
      .option("--force", "Alias de --confirm")
      .option("--guard <garde>", "Garde explicite (confirm|yes|replay)")
      .option("--reason <raison>", "Raison du rejeu")
      .option("--dry-run", "Simulation sans écriture")
      .option("--list", "Lister les rejeux")
      .option("--actor-id <acteur>", "Acteur")
      .option("--tenant-id <tenant>", "Tenant")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.replay(this.options(command)), this.options(command)))
  }
}

export class DoctorCommand extends WebhooksDomainCommand {
  readonly name = "doctor"
  readonly description = "Diagnostique les endpoints, la DLQ, les rejeux et les migrations"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("doctor")
      .description(this.description)
      .option("--orm <orm>", "ORM attendu dans le manifeste")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.doctor(this.options(command)), this.options(command)))
  }
}

export class CapabilitiesCommand extends WebhooksDomainCommand {
  readonly name = "capabilities"
  readonly description = "Liste les capacités de @raiton/webhooks et leur état"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("capabilities")
      .description(this.description)
      .option("--details", "Inclut routes, commandes, outils MCP et événements")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.capabilities(this.options(command)), this.options(command)))
  }
}

export class GenerateCommand extends WebhooksDomainCommand {
  readonly name = "generate"
  readonly description = "Génère les artefacts de persistance ORM-agnostiques et le schéma SQL"
  readonly version = "0.1.0-beta.2"

  register(): void {
    this.cli.command("generate")
      .description(this.description)
      .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
      .option("--dialect <dialect>", "postgres, mysql, sqlite")
      .option("--entity <nom>", "Entité(s) à générer")
      .option("--artifact <nom>", "Artefact(s) à générer")
      .option("--patch", "Met à jour les fichiers générés en préservant la zone d'extension")
      .option("--force", "Remplace les fichiers générés existants")
      .option("--dry-run", "Aucune écriture")
      .option("--json", "Sortie JSON")
      .action((command: Command) => this.done(this.service.generate(this.options(command)), this.options(command)))
  }
}

const DOMAIN_COMMANDS = [InitCommand, EndpointCommand, ReplayCommand, DoctorCommand, CapabilitiesCommand, GenerateCommand]

export default class WebhooksCommand extends WebhooksDomainCommand {
  readonly name = "webhooks"
  readonly description = "Webhooks sortants (@raiton/webhooks)"
  readonly version = "0.1.0-beta.2"

  register(): void {
    const webhooks = this.webhooksParent
    for (const CommandClass of DOMAIN_COMMANDS) {
      const command = new CommandClass(webhooks, this.workdir, this.appdir)
      command.register()
    }
  }
}

export {WebhooksCommand}
