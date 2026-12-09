import { HomeLayout } from "fumadocs-ui/layouts/home";
import { BrandTitle } from "../components/BrandTitle";
import { FSMPlayground } from "../components/playground/FSMPlayground";
import { PLAYGROUND_EXAMPLES } from "../components/playground/examples";

export async function getConfig() {
  return {
    render: "static" as const,
    data: {
      title: "Playground — signalFSM",
      description:
        "Interactive in-browser state machine visualizer and live TypeScript playground for signalFSM.",
    },
  };
}

export default function PlaygroundPage() {
  return (
    <HomeLayout
      githubUrl="https://github.com/sytabaresa/signalFSM"
      nav={{
        title: <BrandTitle />,
        url: "/",
      }}
      links={[
        { text: "Docs", url: "/docs" },
        { text: "Tutorials", url: "/docs/tutorials" },
        { text: "API", url: "/docs/api" },
        { text: "Playground", url: "/playground" },
        { text: "Blog", url: "/blog" },
        { text: "Changelog", url: "/changelog" },
      ]}
    >
      <FSMPlayground
        mode="page"
        title="fetch"
        defaultTab="code"
        examples={PLAYGROUND_EXAMPLES}
      />
    </HomeLayout>
  );
}

