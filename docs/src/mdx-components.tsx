import defaultMdxComponents from "fumadocs-ui/mdx";
import { FSMPlayground } from "./components/playground/FSMPlayground";
import { FSMGraph } from "./components/playground/FSMGraph";
import { SizeValue, SizesTable } from "./components/SizeMetrics";

export default {
  ...defaultMdxComponents,
  FSMPlayground,
  FSMGraph,
  SizeValue,
  SizesTable,
};
