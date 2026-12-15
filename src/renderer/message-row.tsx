import React from 'react';

/**
 * Issue #183 — memoized chat message row.
 *
 * The message list re-rendered every row on each streamed delta. Memoizing
 * means a streaming last row re-renders ONLY itself; earlier rows' props are
 * unchanged and React skips them.
 *
 * `actions` carries the assistant-only action bar (copy/vote/retry); it is
 * excluded from the memo comparison via a ref so an unstable actions element
 * never defeats memoization.
 *
 * `as` is a test seam: pass a component to observe renders (a render spy);
 * production callers omit it and get the real row markup.
 */

export interface MessageRowProps {
  role: 'user' | 'assistant';
  content: string;
  /** Assistant-only action bar (excluded from memo comparison). */
  actions?: React.ReactNode;
  /** Test seam: render this component instead of the real row markup. */
  as?: React.ComponentType<{ content: string }>;
}

function RealMessageRow({ role, content, actions }: MessageRowProps): React.ReactElement {
  if (role === 'user') {
    return (
      <div className="msg user">
        <div className="bubble">{content}</div>
      </div>
    );
  }
  return (
    <div className="msg assistant">
      <div className="assistant-text">{content}</div>
      {actions}
    </div>
  );
}

export function MessageRowView(props: MessageRowProps): React.ReactElement {
  const { as } = props;
  if (as) {
    const Impl = as;
    return <Impl content={props.content} />;
  }
  return <RealMessageRow {...props} />;
}

/**
 * Memoized export — the production render path. Compares only role+content;
 * `actions` is re-created every parent render, so comparing it would defeat
 * memoization entirely.
 */
export const MemoizedMessageRow = React.memo(MessageRowView, (prev, next) => {
  return prev.role === next.role && prev.content === next.content;
});
