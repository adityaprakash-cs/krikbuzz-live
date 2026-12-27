import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, MessageSquare, Send, ShieldCheck } from 'lucide-react';
import { api } from '../api.js';

function formatTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export default function ChatPanel({ matchId, messages, user, onOpenAuth, onMessageSent }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const handleSend = async (e) => {
    e.preventDefault();
    if (!user) {
      onOpenAuth();
      return;
    }
    const clean = text.trim();
    if (!clean) return;
    setSending(true);
    setError('');
    try {
      const res = await api.postChat(matchId, clean);
      if (res.message) onMessageSent?.(res.message);
      setText('');
    } catch (err) {
      if (err.status === 422) {
        setError(`Blocked by AI moderation: ${err.message}`);
      } else if (err.status === 429) {
        setError(err.message || 'Slow down! Max 5 messages per 10 seconds.');
      } else {
        setError(err.message || 'Failed to send message.');
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="card" aria-label="Live fan chat">
      <div className="card-header">
        <h2 className="card-title">
          <MessageSquare size={17} color="#16c47f" aria-hidden="true" />
          Fan Chat
        </h2>
        <span className="badge emerald">
          <ShieldCheck size={11} aria-hidden="true" />
          AI Mod · 5/10s
        </span>
      </div>

      <div className="chat-messages" role="log" aria-live="polite" aria-relevant="additions">
        {messages.length === 0 ? (
          <div className="empty-state">No messages yet. Kick off the banter!</div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`chat-bubble ${user && m.userId === user.id ? 'mine' : ''}`}
            >
              <div className="chat-author">
                <span>
                  <strong>{m.userName}</strong>{' '}
                  {m.userRole === 'admin' && <span className="badge amber">Admin</span>}
                </span>
                <span className="tabular">{formatTime(m.createdAt)}</span>
              </div>
              <div>{m.text}</div>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      <form onSubmit={handleSend} className="form-row">
        <label htmlFor="chat-input" className="sr-only">
          Write a chat message
        </label>
        <input
          id="chat-input"
          className="text-input"
          type="text"
          maxLength={400}
          placeholder={user ? 'Cheer your team…' : 'Sign in to join fan chat'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={sending || (user && !text.trim())}
          aria-label="Send chat message"
        >
          <Send size={15} />
        </button>
      </form>

      {error && (
        <div className="feedback-msg error" role="alert">
          <AlertTriangle size={14} />
          <span>{error}</span>
        </div>
      )}
    </section>
  );
}
