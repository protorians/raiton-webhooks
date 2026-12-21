import fs from "node:fs"
import path from "node:path"
import {loadModuleConfig, resolveWebhooksConfig, writeModuleConfig} from "../config.ts"
import type {WebhooksModuleConfig, WebhooksModuleConfigInput} from "../types.ts"

export function projectExists(workdir: string): boolean {
  return fs.existsSync(path.join(workdir, "package.json"))
}

export async function loadResolvedConfig(workdir: string): Promise<WebhooksModuleConfig> {
  return resolveWebhooksConfig((await loadModuleConfig(workdir)) ?? {})
}

export function parseInput(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") return value
  const candidatePath = path.resolve(value)
  if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
    return JSON.parse(fs.readFileSync(candidatePath, "utf-8"))
  }
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

export function boolean(value: unknown, fallback = false): boolean {
  if (value === undefined) return fallback
  if (typeof value === "boolean") return value
  return String(value) === "true" || String(value) === "1"
}

export function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).flatMap(item => item.split(",")).map(item => item.trim()).filter(Boolean)
  if (typeof value === "string") return value.split(",").map(item => item.trim()).filter(Boolean)
  return []
}

export {loadModuleConfig, writeModuleConfig, resolveWebhooksConfig}
export type {WebhooksModuleConfig, WebhooksModuleConfigInput}
