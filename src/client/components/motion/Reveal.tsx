import React, { useEffect, useRef, useState } from 'react';

interface RevealProps {
  children: React.ReactNode;
  className?: string;
  /** Delay in ms, applied through the --nc-delay custom property. */
  delay?: number;
  variant?: 'up' | 'clip' | 'fade';
  as?: 'div' | 'section' | 'figure' | 'article' | 'li';
}

/**
 * Marks a module as "in view" once. The visible state is pure CSS (see .nc-reveal
 * in index.css), so prefers-reduced-motion just shows the content immediately.
 */
export const Reveal: React.FC<RevealProps> = ({
  children,
  className = '',
  delay = 0,
  variant = 'up',
  as = 'div',
}) => {
  const ref = useRef<HTMLElement | null>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '0px 0px -6% 0px', threshold: 0.05 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [inView]);

  const Tag = as as React.ElementType;
  return (
    <Tag
      ref={ref}
      className={`nc-reveal ${className}`}
      data-in={inView ? 'true' : 'false'}
      data-variant={variant}
      style={delay ? ({ '--nc-delay': `${delay}ms` } as React.CSSProperties) : undefined}
    >
      {children}
    </Tag>
  );
};
