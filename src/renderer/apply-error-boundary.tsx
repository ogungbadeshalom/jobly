import React from 'react';

/**
 * Issue #282 D6: a malformed apply:review payload threw inside ApplyPanel
 * (undefined.length) and React unmounted the WHOLE tree — the app went
 * white-screen and needed a restart. This boundary scopes the blast radius:
 * any render error in the applications surface degrades to an inline error
 * state while the rest of the app (chat, sidebar, modals) stays alive.
 *
 * Logic-level on purpose (no styling churn): the boundary and the inline
 * error carry data-testids so tests pin the contract; visual polish is
 * styling and must not collide with the ApplyPanel pagination work (#279).
 */

interface Props {
  /** Label used in the inline error so it is diagnosable in QA shots. */
  surface: string;
  children: React.ReactNode;
}

interface State {
  error: Error | null;
}

export class ApplyErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Keep the failure diagnosable — the renderer console is the first place
    // QA looks. Never rethrow: the whole point is staying alive.
    console.error(`[apply:${this.props.surface}] render error:`, error.message, info.componentStack);
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div className="apply-boundary-error" data-testid="apply-boundary-error" role="alert">
          The applications panel hit an error and was reset. Your queue data is safe — try again
          or restart the run.{' '}
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
          >
            Retry panel
          </button>
          <code className="apply-boundary-detail">{this.state.error.message}</code>
        </div>
      );
    }
    return this.props.children;
  }
}
