/** How many of the parts are done, as a ring that fills clockwise from the top. */
export function ProgressRing(props: { done: number; total: number }) {
  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const filled = (props.done / props.total) * circumference;
  return (
    <svg aria-hidden="true" viewBox="0 0 18 18" className="size-4.5 shrink-0 -rotate-90">
      <circle cx="9" cy="9" r={radius} fill="none" strokeWidth="2" className="stroke-border" />
      <circle
        cx="9"
        cy="9"
        r={radius}
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={`${filled} ${circumference}`}
        className="stroke-primary transition-all duration-500 ease-out data-[empty=true]:opacity-0"
        data-empty={props.done === 0}
      />
    </svg>
  );
}
