"use client";

import { motion, type Variants } from "motion/react";
import { cn } from "@/lib/utils";

/**
 * Staged text reveal adapted from Motion Primitives' `text-effect` (MIT).
 * Renders per character, word or line and animates the units in sequence.
 */

export type TextPreset = "fade" | "slide" | "scale" | "blur" | "fade-in-blur";

const PRESETS: Record<TextPreset, { container: Variants; item: Variants }> = {
  fade: {
    container: { hidden: {}, visible: { transition: { staggerChildren: 0.05 } } },
    item: { hidden: { opacity: 0 }, visible: { opacity: 1 } },
  },
  slide: {
    container: { hidden: {}, visible: { transition: { staggerChildren: 0.05 } } },
    item: { hidden: { opacity: 0, y: 16 }, visible: { opacity: 1, y: 0 } },
  },
  scale: {
    container: { hidden: {}, visible: { transition: { staggerChildren: 0.05 } } },
    item: { hidden: { opacity: 0, scale: 0.8 }, visible: { opacity: 1, scale: 1 } },
  },
  blur: {
    container: { hidden: {}, visible: { transition: { staggerChildren: 0.04 } } },
    item: {
      hidden: { opacity: 0, filter: "blur(8px)" },
      visible: { opacity: 1, filter: "blur(0px)" },
    },
  },
  "fade-in-blur": {
    container: { hidden: {}, visible: { transition: { staggerChildren: 0.05 } } },
    item: {
      hidden: { opacity: 0, filter: "blur(10px)", y: 10 },
      visible: { opacity: 1, filter: "blur(0px)", y: 0 },
    },
  },
};

export function AnimatedText({
  text,
  per = "word",
  preset = "slide",
  className,
  itemClassName,
  delay = 0,
  as: Tag = "span",
}: {
  text: string;
  per?: "char" | "word" | "line";
  preset?: TextPreset;
  className?: string;
  itemClassName?: string;
  delay?: number;
  as?: "span" | "p" | "h1" | "h2" | "div";
}) {
  const units =
    per === "char" ? Array.from(text) : per === "line" ? text.split("\n") : text.split(/(\s+)/);
  const { container, item } = PRESETS[preset] ?? PRESETS.slide;

  return (
    <Tag className={cn("inline-block", className)}>
      <motion.span
        className="inline-block whitespace-pre-wrap"
        variants={container}
        initial="hidden"
        animate="visible"
        transition={{ delayChildren: delay }}
      >
        {units.map((unit, index) =>
          unit.trim() === "" ? (
            <span key={index}>{unit}</span>
          ) : (
            <motion.span key={index} variants={item} className={cn("inline-block", itemClassName)}>
              {unit}
            </motion.span>
          ),
        )}
      </motion.span>
    </Tag>
  );
}
