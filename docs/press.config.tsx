import { createPress, recommendedPreset } from "fumapress";
import { metaSchema, pageSchema } from "fumapress/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import { BrandTitle } from "./src/components/BrandTitle";

const content = defineDocs({
  dir: "content",
  docs: {
    async: true,
    schema: pageSchema,
    lastModified: true,
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
  meta: {
    schema: metaSchema,
  },
});

export default createPress(content.toFumadocsSource()).config({
  preset: recommendedPreset({
    image: false,
    llms: {
      routes: "all",
    },
    rss: {
      title: "signalFSM Updates",
      description: "Releases, architecture deep dives, and guides for signalFSM.",
    },
  }),
  site: {
    name: "signalFSM",
    baseUrl: process.env.SITE_URL ?? "https://signalfsm.dev",
    git: {
      provider: "github",
      user: "sytabaresa",
      repo: "signalFSM",
      branch: "main",
      rootDir: "docs",
    },
  },
  head: [
    { tag: "link", attrs: { rel: "icon", type: "image/png", href: "/isologo.png" } },
    { tag: "link", attrs: { rel: "apple-touch-icon", href: "/isologo.png" } },
    { tag: "meta", attrs: { name: "theme-color", content: "#0f172a" } },
    { tag: "meta", attrs: { property: "og:site_name", content: "signalFSM" } },
    { tag: "meta", attrs: { property: "og:image", content: "/isologo.png" } },
    { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
    { tag: "meta", attrs: { name: "twitter:image", content: "/isologo.png" } },
    { tag: "link", attrs: { rel: "preconnect", href: "https://fonts.googleapis.com" } },
    { tag: "link", attrs: { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: "" } },
    {
      tag: "link",
      attrs: {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Geist:ital,wght@0,100..900;1,100..900&family=JetBrains+Mono:ital,wght@0,100..800;1,100..800&display=swap",
      },
    },
  ],
  ui: {
    layoutProps: {
      githubUrl: "https://github.com/sytabaresa/signalFSM",
      nav: {
        title: <BrandTitle />,
        url: "/",
      },
      links: [
        { text: "Docs", url: "/docs" },
        { text: "Tutorials", url: "/docs/tutorials" },
        { text: "API", url: "/docs/api" },
        { text: "Playground", url: "/playground" },
        { text: "Blog", url: "/blog" },
        { text: "Changelog", url: "/changelog" },
      ],
    },
  },
});
