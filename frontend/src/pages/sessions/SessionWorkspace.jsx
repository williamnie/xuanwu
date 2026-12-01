import TurtleLoader from '../../components/TurtleLoader';
import NewSessionWorkspace from './NewSessionWorkspace';
import SessionChatWorkspace from './SessionChatWorkspace';
import { tx } from '../../i18n/tx.js';

export default function SessionWorkspace({ loading, activeView, chatProps, newSessionProps }) {
  if (loading) {
    return (
      <div className="session-loading-stage">
        <TurtleLoader label={tx('s.sessions.SessionWorkspace.1')} />
      </div>
    );
  }

  return (
    <div className="sessions-client-container client-animate-fade-in">
      <main className="sessions-client-main">
        {activeView === 'chat' && <SessionChatWorkspace {...chatProps} />}
        {activeView === 'new' && <NewSessionWorkspace {...newSessionProps} />}
      </main>
    </div>
  );
}
