import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode; resetKey: string };
type State = { error: Error | null };

export class RouteErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep diagnostics in the browser console without exposing a stack trace in
    // the operator interface.
    console.error("Route render failed", error, info.componentStack);
  }

  componentDidUpdate(previous: Props): void {
    if (previous.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;

    return (
      <section className="route-error" role="alert" aria-labelledby="route-error-heading">
        <span aria-hidden="true">!</span>
        <div>
          <p className="panel__meta">Deze pagina kon niet worden getoond</p>
          <h1 id="route-error-heading">De interface liep vast, je gegevens niet.</h1>
          <p>Probeer deze pagina opnieuw. Blijft dit gebeuren, vernieuw dan het dashboard en noteer wat je net opende.</p>
          <button onClick={() => this.setState({ error: null })} type="button">Pagina opnieuw proberen</button>
        </div>
      </section>
    );
  }
}
