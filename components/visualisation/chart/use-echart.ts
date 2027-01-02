"use client";

import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { init, type EChartsCoreOption, type EChartsType } from "echarts/core";

import type { Clicked } from "@/utils/visualisation/chart-option";

/** The element a chart is drawn in, as big as its place, and its size and font. */
export function useEchart() {
  const box = useRef<HTMLDivElement>(null);
  const drawn = useRef<EChartsType | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [font, setFont] = useState("sans-serif");

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const instance = init(element, null, { renderer: "svg" });
    drawn.current = instance;
    const measure = () => {
      if (element.clientWidth === 0) return;
      instance.resize();
      setSize({ width: element.clientWidth, height: element.clientHeight });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    setFont(getComputedStyle(element).fontFamily);
    return () => {
      observer.disconnect();
      instance.dispose();
      drawn.current = null;
    };
  }, []);

  return { box, drawn, ...size, font };
}

export function useDrawn(
  { drawn, width }: Pick<ReturnType<typeof useEchart>, "drawn" | "width">,
  option: EChartsCoreOption,
  onClick: (clicked: Clicked) => void,
) {
  const clicked = useEffectEvent((e: unknown) => onClick(e as Clicked));
  useLayoutEffect(() => {
    const instance = drawn.current;
    if (!instance) return;
    const listen = (e: unknown) => clicked(e);
    instance.on("click", listen);
    return () => {
      // the chart itself may be gone first
      if (!instance.isDisposed()) instance.off("click", listen);
    };
  }, [drawn]);
  useLayoutEffect(() => {
    if (width === 0 || !drawn.current) return;
    drawn.current.setOption(option, { notMerge: true });
    // now, not on the next frame: printing doesn't wait for one
    drawn.current.getZr().flush();
  }, [drawn, option, width]);
}
