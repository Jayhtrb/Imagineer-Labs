"use client";

import { motion } from "motion/react";
import { cn } from "@/lib/utils";

/**
 * Animated numeric readout adapted from Motion Primitives' `sliding-number`
 * (MIT). Each digit is a vertical strip that springs to the target digit.
 */

function Digit({ value }: { value: number }) {
  return (
    <span
      className="relative inline-block h-[1em] w-[0.62em] overflow-hidden align-baseline"
      aria-hidden="true"
    >
      <motion.span
        className="absolute inset-x-0 top-0 flex flex-col items-center"
        animate={{ y: `-${value * 10}%` }}
        transition={{ type: "spring", stiffness: 260, damping: 26 }}
      >
        {Array.from({ length: 10 }, (_, digit) => (
          <span
            key={digit}
            className="flex h-[1em] w-full items-center justify-center leading-none"
          >
            {digit}
          </span>
        ))}
      </motion.span>
    </span>
  );
}

export function SlidingNumber({
  value,
  decimals = 0,
  className,
}: {
  value: number;
  decimals?: number;
  className?: string;
}) {
  const formatted = Number(value).toFixed(decimals);
  return (
    <span
      className={cn("inline-flex items-baseline tabular-nums", className)}
      aria-label={formatted}
    >
      {Array.from(formatted).map((character, index) =>
        /\d/.test(character) ? (
          <Digit key={index} value={Number(character)} />
        ) : (
          <span key={index} aria-hidden="true" className="inline-block">
            {character}
          </span>
        ),
      )}
    </span>
  );
}
