import type { Html } from "effect/ui/html";

export const mark = <M>(h: Html.H<M>) =>
  h.img.attrs({
    alt: "",
    class: "mark",
    height: "28",
    src: "/favicon.svg",
    width: "28",
  });

export const githubIcon = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({
      "aria-hidden": "true",
      class: "icon",
      fill: "currentColor",
      height: "15",
      viewBox: "0 0 16 16",
      width: "15",
    })
    .children(
      h.path.attr(
        "d",
        "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
      )
    );

export const copyIcon = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({
      "aria-hidden": "true",
      class: "icon",
      fill: "none",
      height: "14",
      stroke: "currentColor",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-width": "1.75",
      viewBox: "0 0 16 16",
      width: "14",
    })
    .children(
      h.rect.attrs({ height: "9", rx: "1.75", width: "9", x: "5.5", y: "5.5" }),
      h.path.attr(
        "d",
        "M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"
      )
    );

export const checkIcon = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({
      "aria-hidden": "true",
      class: "icon icon-check",
      fill: "none",
      height: "14",
      stroke: "currentColor",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-width": "2",
      viewBox: "0 0 16 16",
      width: "14",
    })
    .children(h.polyline.attr("points", "3.25 8.5 6.5 11.75 12.75 4.5"));

export const stepIcon = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({
      "aria-hidden": "true",
      class: "icon",
      fill: "none",
      height: "13",
      stroke: "currentColor",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-width": "1.75",
      viewBox: "0 0 16 16",
      width: "13",
    })
    .children(h.polyline.attr("points", "4.5 6.25 8 9.75 11.5 6.25"));
