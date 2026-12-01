import { type FormEvent, useEffect, useRef, useState } from "react";
import { metarCommand } from "../../shared/metar";
import { MetarCard } from "./metar";

const COMMANDS = [
  { name: "metar", usage: "/metar ICAO", description: "Tempo atual de um aeroporto" },
];

/**
 * Commands typed after "/": a list of suggestions, then the answer below it.
 * Nothing is sent to the chat; only this person sees the answer.
 */
export function CommandPalette({ initialText, onClose }: { initialText: string; onClose: () => void }) {
  const [text, setText] = useState(initialText);
  // A complete command that arrived ready, such as a pasted one, is answered right away.
  const [airport, setAirport] = useState(() => metarCommand(initialText));
  const [problem, setProblem] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const typed = text.trimStart();
  const name = typed.slice(1).split(/\s/)[0].toLowerCase();
  const hasArgument = /\s/.test(typed);
  const suggestions = typed.startsWith("/") ? COMMANDS.filter((command) => hasArgument ? command.name === name : command.name.startsWith(name)) : [];
  const completion = !hasArgument ? suggestions[0] : undefined;

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const complete = (command: string) => {
    setText(`/${command} `);
    setProblem("");
    inputRef.current?.focus();
  };

  const run = (event: FormEvent) => {
    event.preventDefault();
    if (completion) {
      complete(completion.name);
      return;
    }
    const icao = metarCommand(text);
    setAirport(icao);
    setProblem(icao ? "" : suggestions.length ? "Digite o código ICAO de 4 caracteres, como /metar SBGR." : "Comando desconhecido.");
  };

  return (
    <section className="command-palette" role="dialog" aria-label="Comandos">
      <header>
        <strong>Comandos</strong>
        <button type="button" onClick={onClose} aria-label="Fechar comandos">×</button>
      </header>
      <form onSubmit={run}>
        <input
          ref={inputRef}
          value={text}
          onChange={(event) => {
            if (!event.target.value) {
              onClose();
              return;
            }
            setText(event.target.value);
            setProblem("");
          }}
          onKeyDown={(event) => {
            if (event.key !== "Tab" || event.shiftKey || !completion) return;
            event.preventDefault();
            complete(completion.name);
          }}
          aria-label="Comando"
          autoComplete="off"
          spellCheck={false}
          maxLength={40}
        />
      </form>
      {suggestions.length > 0
        ? <ul>
          {suggestions.map((command) => (
            <li key={command.name}>
              <button type="button" className={completion === command ? "highlighted" : ""} onClick={() => complete(command.name)}>
                <b>{command.usage}</b><span>{command.description}</span>
              </button>
            </li>
          ))}
        </ul>
        : <p role="status">Nenhum comando com esse nome.</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      {airport && <MetarCard key={airport} icao={airport} />}
      <small>Só você vê o resultado. Nada é enviado ao chat.</small>
    </section>
  );
}
