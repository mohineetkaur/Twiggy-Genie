import { useRef, useState } from "react";

/** Browser speech APIs (Chrome, Edge, Safari). en-IN copes reasonably with Hinglish. */
export function useVoice(onFinal: (text: string) => void) {
  const Recognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const rec = useRef<any>(null);

  const toggle = () => {
    if (listening) return void rec.current?.stop();
    const r = new Recognition();
    r.lang = "en-IN";
    r.onresult = (e: any) => onFinal(e.results[0][0].transcript);
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    setListening(true);
    r.start();
  };
  const say = (text: string) => {
    if (!speak || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/[*•⚠️✅]/g, "").replace(/₹/g, "rupees "));
    u.lang = "en-IN";
    window.speechSynthesis.speak(u);
  };
  return { supported: !!Recognition, listening, toggle, speak, setSpeak, say };
}
