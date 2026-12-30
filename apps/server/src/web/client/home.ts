import { Effect } from "effect";
import { HtmlHydrate } from "effect/ui/html";

import { HomePage, HomeProps } from "../home.js";
import { start } from "./start.js";

import "../site.css";

Effect.runFork(
  start(HomeProps, (props, container, state) =>
    HtmlHydrate.hydrateEffect(HomePage, props, container, state)
  )
);
