import { HomeLayout } from "fumadocs-ui/layouts/home";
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
        title: (
          <span className="inline-flex items-center gap-2 font-semibold tracking-tight">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-indigo-600 text-xs font-bold text-white">
              sF
            </span>
            <span>signalFSM</span>
            <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-mono font-medium text-indigo-500 dark:text-indigo-400">
              v0.1.0
            </span>
          </span>
        ),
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

