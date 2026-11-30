import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from './Button';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches render errors anywhere below it. Without this, one error in any
 * component unmounted the whole app and left a white page with no way out
 * (reported by a school's care team, Nov 2026).
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('bijleer.school render error:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-md p-8 text-center">
          <h1 className="text-xl font-semibold text-gray-900 mb-2">Er ging iets mis</h1>
          <p className="text-gray-600 mb-6">
            Deze pagina kon niet getoond worden. Herlaad de pagina; je gegevens zijn niet verloren.
            Blijft het gebeuren, stuur dan een schermafbeelding naar info@bijleren.eu.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Button onClick={() => window.location.reload()}>Pagina herladen</Button>
            <Button variant="secondary" onClick={() => window.location.assign('/')}>
              Naar de startpagina
            </Button>
          </div>
          <p className="mt-6 text-xs text-gray-400 break-words">{this.state.error.message}</p>
        </div>
      </div>
    );
  }
}
