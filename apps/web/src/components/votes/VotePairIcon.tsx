import type { SVGProps } from "react";

/** Minimal pair of vote arrows: upvote on the left, downvote on the right. */
export const VotePairIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 20 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    {...props}
  >
    <path d="M5 12.5V3.5" />
    <path d="M2 6.5 5 3.5l3 3" />
    <path d="M15 3.5v9" />
    <path d="M12 9.5l3 3 3-3" />
  </svg>
);
