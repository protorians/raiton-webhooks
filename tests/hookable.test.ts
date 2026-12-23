import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {getHookableMetadata, resolveArtifacts} from "raiton/core"
import * as artifacts from "../source/artifacts.ts"

describe("hookable artifacts", () => {
  it("marks every mountable artifact except plugins as hookable", () => {
    const resolved = resolveArtifacts(artifacts)
    const hookable = resolved.filter(artifact => artifact.kind !== "plugin")
    expect(hookable.length).toBeGreaterThan(0)
    for (const artifact of hookable) {
      expect(getHookableMetadata(artifact.construct), artifact.name).toBeDefined()
    }
  })
})
