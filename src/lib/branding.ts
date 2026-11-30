type AppBranding = {
  title: string
  favicon: string
  pingFavicon: string
  manifest: string
  appIcon: string
}

export type BrandingVariant = "production" | "preview" | "dev"

declare const __BRANDING_VARIANT__: BrandingVariant

const productionBranding: AppBranding = {
  title: "Peepochat",
  favicon: "/branding/icon.svg",
  pingFavicon: "/branding/icon-ping.svg",
  manifest: "/manifest.webmanifest",
  appIcon: "/branding/appicon.png",
}

const previewBranding: AppBranding = {
  title: "Peepochat Preview",
  favicon: "/branding/icon.svg",
  pingFavicon: "/branding/icon-ping.svg",
  manifest: "/manifest-canary.webmanifest",
  appIcon: "/branding/appicon-canary.png",
}

const devBranding: AppBranding = {
  title: "Peepochat Dev",
  favicon: "/branding/icon.svg",
  pingFavicon: "/branding/icon-ping.svg",
  manifest: "/manifest-dev.webmanifest",
  appIcon: "/branding/appicon-dev.png",
}

export function resolveBrandingVariant(
  cloudflareBranch: string | undefined
): BrandingVariant {
  if (cloudflareBranch === undefined || cloudflareBranch === "") {
    return "dev"
  }

  if (cloudflareBranch === "prod") {
    return "production"
  }

  return "preview"
}

export function brandingForVariant(variant: BrandingVariant): AppBranding {
  switch (variant) {
    case "production":
      return productionBranding
    case "preview":
      return previewBranding
    case "dev":
      return devBranding
  }
}

export const APP_BRANDING = brandingForVariant(
  typeof __BRANDING_VARIANT__ === "undefined" ? "dev" : __BRANDING_VARIANT__
)
