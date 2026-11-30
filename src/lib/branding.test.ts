import { describe, expect, test } from "bun:test"

import {
  APP_BRANDING,
  brandingForVariant,
  resolveBrandingVariant,
} from "@/lib/branding"

describe("resolveBrandingVariant", () => {
  test("maps the Cloudflare branch to a variant", () => {
    expect(resolveBrandingVariant(undefined)).toBe("dev")
    expect(resolveBrandingVariant("")).toBe("dev")
    expect(resolveBrandingVariant("prod")).toBe("production")
    expect(resolveBrandingVariant("main")).toBe("preview")
    expect(resolveBrandingVariant("Main")).toBe("preview")
  })
})

describe("brandingForVariant", () => {
  test("gives each variant its own title, manifest and app icon", () => {
    const variants = (["production", "preview", "dev"] as const).map(
      brandingForVariant
    )

    for (const key of ["title", "manifest", "appIcon"] as const) {
      expect(new Set(variants.map((branding) => branding[key])).size).toBe(3)
    }
  })

  test("uses the injected variant for the app branding", () => {
    expect(APP_BRANDING).toBe(brandingForVariant("dev"))
  })
})
