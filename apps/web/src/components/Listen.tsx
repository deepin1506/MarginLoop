import { messageOfVoice, speak, stopSpeaking, useSpeaking } from "../voice";
import { t, tr } from "../i18n";
import { useToast } from "./toast";
import { Icon } from "./ui";

/** Reads a text aloud. An ID that starts with "page" stops when the seller moves to another screen. */
export function Listen({ id, text }: { id: string; text: string }) {
  const speaking = useSpeaking() === id;
  const toast = useToast();
  const press = () => {
    if (speaking) return stopSpeaking();
    speak(id, text).catch((e) => toast.show({ id: "voice", tone: "warn", text: tr(messageOfVoice(e)) }));
  };
  return (
    <button type="button" className="listen" aria-pressed={speaking} onClick={press}>
      <Icon name={speaking ? "stop" : "speaker"} /> {speaking ? t("Stop") : t("Listen")}
    </button>
  );
}
