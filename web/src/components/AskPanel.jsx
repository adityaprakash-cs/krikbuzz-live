import React, { useState, useRef } from 'react';
import { Mic, MicOff, Send, ShieldAlert, Sparkles } from 'lucide-react';
import { api } from '../api.js';

const QUICK_PROMPTS = [
  'Who is the top scorer?',
  'Who is the best bowler?',
  'What is the current run rate?',
  'How many fours and sixes?',
  'What happened on the last ball?',
  'What is the weather?',
];

export default function AskPanel({ matchId }) {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]);
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const recognitionRef = useRef(null);

  const SpeechRecognition =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  const ask = async (q) => {
    const clean = String(q || '').trim();
    if (!clean) return;
    setAsking(true);
    setQuestion('');
    setVoiceError('');
    try {
      const res = await api.askMatch(matchId, clean);
      setHistory((prev) => [
        { id: Date.now(), question: clean, ...res },
        ...prev,
      ]);
    } catch (err) {
      setHistory((prev) => [
        {
          id: Date.now(),
          question: clean,
          answer: err.message || 'Unable to query match analyst right now.',
          refused: true,
          source: 'error',
          citations: [],
        },
        ...prev,
      ]);
    } finally {
      setAsking(false);
    }
  };

  const toggleVoice = () => {
    if (!SpeechRecognition) {
      setVoiceError('Voice input is not supported in this browser.');
      return;
    }
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const rec = new SpeechRecognition();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    recognitionRef.current = rec;
    setVoiceError('');
    setListening(true);

    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      setListening(false);
      if (transcript) {
        setQuestion(transcript);
        ask(transcript);
      }
    };
    rec.onerror = () => {
      setListening(false);
      setVoiceError('Could not capture voice input. Try typing your question.');
    };
    rec.onend = () => setListening(false);
    rec.start();
  };

  return (
    <section className="card" aria-label="Ask the match AI analyst">
      <div className="card-header">
        <h2 className="card-title">
          <Sparkles size={17} color="#38bdf8" aria-hidden="true" />
          Ask the Match
        </h2>
        <span className="badge sky">Zero hallucination</span>
      </div>

      <div className="chip-row" aria-label="Suggested questions">
        {QUICK_PROMPTS.map((p) => (
          <button
            key={p}
            type="button"
            className="prompt-chip"
            disabled={asking}
            onClick={() => ask(p)}
          >
            {p}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(question);
        }}
        className="form-row"
        style={{ marginBottom: 10 }}
      >
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about the match
        </label>
        <input
          id="ask-input"
          className="text-input"
          type="text"
          placeholder="Ask about score, top scorer, wickets, overs…"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        {SpeechRecognition && (
          <button
            type="button"
            className={`icon-btn ${listening ? 'active' : ''}`}
            onClick={toggleVoice}
            aria-label={listening ? 'Stop voice input' : 'Ask with voice'}
            title="Voice Ask the Match"
          >
            {listening ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={asking || !question.trim()} aria-label="Ask question">
          <Send size={15} />
        </button>
      </form>

      {voiceError && (
        <div className="feedback-msg error" role="alert" style={{ marginBottom: 8 }}>
          <span>{voiceError}</span>
        </div>
      )}

      <div className="ask-thread">
        {history.length === 0 ? (
          <div className="empty-state">
            Ask anything about the stored deliveries — if the data can&apos;t answer it, the AI refuses instead of guessing.
          </div>
        ) : (
          history.map((item) => (
            <article key={item.id} className={`qa-card ${item.refused ? 'refused' : ''}`}>
              <div className="qa-q">{item.question}</div>
              <div className="qa-a">{item.answer}</div>
              <div className="qa-foot">
                {item.refused ? (
                  <span className="badge amber">
                    <ShieldAlert size={11} aria-hidden="true" />
                    Refused (out of match data)
                  </span>
                ) : (
                  <span className="badge emerald">Grounded in DB</span>
                )}
                {item.source && <span className="badge">{item.source}</span>}
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
