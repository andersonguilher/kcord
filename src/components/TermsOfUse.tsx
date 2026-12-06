import { useState } from "react";
import { VOICE_SAMPLE_SECONDS } from "../../shared/voice-sample";

type TermsOfUseProps = {
  /** Saves the voice consent, then the acceptance. Rejects with a readable message. */
  onAccept: () => Promise<void>;
};

/**
 * Blocking terms screen. One agreement covers the terms, the privacy notice and the
 * voice sample for SkyHub: whoever does not accept does not use the app.
 */
export function TermsOfUse({ onAccept }: TermsOfUseProps) {
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAccept();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível salvar sua resposta.");
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section className="afk-dialog terms-dialog" role="dialog" aria-modal="true" aria-labelledby="terms-title">
        <header><h2 id="terms-title">Termos de uso e privacidade</h2></header>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable so keyboard users can read the whole text. */}
        <div className="terms-body" tabIndex={0} role="region" aria-label="Texto dos termos">
          <p>O KCord é uma comunidade para conversa por texto e voz, envio de arquivos e compartilhamento de tela, e você concorda em usá-lo com respeito às outras pessoas e às leis brasileiras. Tratamos seus dados conforme a Lei Geral de Proteção de Dados (Lei nº 13.709/2018): guardamos só o necessário para o app funcionar, como seu identificador, nome e foto do Discord, suas mensagens, os arquivos que você envia e as configurações da comunidade, e não os vendemos. Você pode pedir a qualquer momento confirmação do tratamento, acesso, correção ou exclusão dos seus dados, e retirar consentimentos dados, escrevendo para <a href="mailto:suporte@skymetrics.com.br">suporte@skymetrics.com.br</a>.</p>
          <p>Para ajudar no desenvolvimento, o app envia ao proprietário do KCord relatos de erros e falhas, com o tipo do erro, a versão do app, o sistema operacional e o navegador, junto com o seu nome e identificador do Discord, para que ele possa entender e resolver o problema. Esses relatos não incluem o conteúdo das suas mensagens nem áudio.</p>
          <p>Estamos também treinando as vozes do projeto SkyHub, de geração neural de voz. Ao aceitar, você autoriza a gravação de até {VOICE_SAMPLE_SECONDS} segundos da sua fala durante as chamadas, só enquanto você fala, juntados em um arquivo. A voz é dado pessoal sensível, e <strong>essa autorização é condição para usar o KCord: quem não aceitar não poderá usar o app</strong>. Você pode retirar a autorização quando quiser nas configurações de áudio, o que apaga a sua amostra e encerra o seu acesso até um novo aceite.</p>
        </div>
        <label className="terms-check">
          <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
          <span>Li e aceito os termos de uso e o aviso de privacidade, e autorizo a gravação de {VOICE_SAMPLE_SECONDS} segundos da minha voz para o projeto SkyHub.</span>
        </label>
        {error && <p className="audio-settings-error" role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={!agreed || busy} onClick={() => void submit()}>Aceitar e continuar</button>
        </footer>
      </section>
    </div>
  );
}
