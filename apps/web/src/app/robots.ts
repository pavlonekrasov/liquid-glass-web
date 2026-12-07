import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/github";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/lab", "/llms.txt", "/llms-full.txt"],
        disallow: ["/studies"],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
