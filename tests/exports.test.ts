import {describe, expect, it} from "bun:test"
import * as pkg from "../source/index.ts"

describe("@raiton/webhooks public surface", () => {
  it("exposes the package barrel", () => {
    expect(pkg.PACKAGE_NAME).toBe("@raiton/webhooks")
  })

  it("declares its manifest name and entry point", async () => {
    const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
    expect(manifest.name).toBe("@raiton/webhooks")
    expect(manifest.main).toBe("./source/index.ts")
  })
})
