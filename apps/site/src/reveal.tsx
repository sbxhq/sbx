import { useEffect, useRef } from "react";

// Only what starts below the fold waits, so the prerendered page never hides what's already on screen.
export function Reveal(props: { children: React.ReactNode; className?: string }) {
  const revealRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = revealRef.current;
    if (element === null || element.getBoundingClientRect().top < window.innerHeight) return;
    element.dataset.reveal = "waiting";
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        element.dataset.reveal = "shown";
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={revealRef} data-reveal="shown" className={props.className}>
      {props.children}
    </div>
  );
}
