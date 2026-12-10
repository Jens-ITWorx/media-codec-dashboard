import { useEffect, useRef, useState } from "react";
import "./MediaJourney.css";

const steps = [
  { title: "Bibliotheek", subtitle: "Alles begint bij je collectie", detail: "Films en series samenbrengen in één helder overzicht." },
  { title: "Analyse", subtitle: "Een scherp oog voor kwaliteit", detail: "Bronkwaliteit en afspeelbaarheid beoordelen vóór een omzetting." },
  { title: "Verwerking", subtitle: "Ruimte maken, detail bewaken", detail: "Geschikte bestanden verwerken, met prioriteit op verwachte ruimtebesparing." },
  { title: "Controle", subtitle: "Vertrouwen in het resultaat", detail: "Het resultaat toetsen aan de kwaliteitsvoorwaarden voordat het wordt geaccepteerd." },
];

export function MediaJourney() {
  const [step, setStep] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  const [visible, setVisible] = useState(true);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!preference) return;
    const update = () => setReducedMotion(preference.matches);
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    let inView = true;
    const update = () => setVisible(inView && !document.hidden);
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; update(); }, { threshold: .15 });
    if (root.current) observer?.observe(root.current);
    document.addEventListener("visibilitychange", update);
    update();
    return () => { observer?.disconnect(); document.removeEventListener("visibilitychange", update); };
  }, []);
  const playing = !paused && !reducedMotion && visible;
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setStep(current => (current + 1) % steps.length), 4800);
    return () => window.clearInterval(timer);
  }, [playing]);
  return (
    <section ref={root} className="splash-story splash-journey" data-step={step} data-playing={playing} aria-label="Ontdek de mediaworkflow">
      <div className="splash-journey__scene">
        <div className="splash-journey__toolbar"><span>Van collectie tot controle</span><button type="button" aria-pressed={paused} disabled={reducedMotion} onClick={() => setPaused(value => !value)}>{reducedMotion ? "Beweging beperkt" : paused ? "Animatie afspelen" : "Animatie pauzeren"}</button></div>
        <svg className="splash-journey__art" viewBox="0 0 640 290" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="journey-sky" x2="0" y2="1"><stop stopColor="#234e5b" /><stop offset="1" stopColor="#d2a57b" /></linearGradient>
            <linearGradient id="journey-night" x2="1" y2="1"><stop stopColor="#354767" /><stop offset="1" stopColor="#12232d" /></linearGradient>
            <linearGradient id="journey-forest" x2="1" y2="1"><stop stopColor="#89b6a0" /><stop offset="1" stopColor="#173f3c" /></linearGradient>
            <linearGradient id="journey-beam"><stop stopColor="#a7f5db" stopOpacity="0" /><stop offset=".5" stopColor="#a7f5db" stopOpacity=".7" /><stop offset="1" stopColor="#a7f5db" stopOpacity="0" /></linearGradient>
          </defs>
          <ellipse className="journey-orbit" cx="320" cy="150" rx="252" ry="94" stroke="#83b8b0" strokeOpacity=".2" strokeDasharray="3 10" />
          <ellipse cx="320" cy="260" rx="216" ry="18" fill="#050e14" fillOpacity=".45" />
          <path className="journey-stream" d="M70 205C180 278 440 280 575 160" stroke="#b1ebd7" strokeOpacity=".5" strokeDasharray="2 24" strokeWidth="3" />
          <g className="journey-card journey-card--left">
            <rect width="142" height="184" rx="12" fill="url(#journey-forest)" stroke="#c5dfd2" strokeOpacity=".5" />
            <path d="M0 145L45 50L95 145M50 150L100 30L142 140V184H0Z" fill="#143f3a" /><path d="M24 184L85 90L70 184" fill="#93c0ab" fillOpacity=".45" />
            <rect x="14" y="14" width="31" height="4" rx="2" fill="#d8f0e2" fillOpacity=".6" />
          </g>
          <g className="journey-card journey-card--right">
            <rect width="142" height="184" rx="12" fill="url(#journey-night)" stroke="#b9c4e2" strokeOpacity=".5" />
            <circle cx="102" cy="116" r="51" fill="#8ca9b4" fillOpacity=".55" /><path d="M41 122Q95 80 139 94" stroke="#c2e3e1" strokeWidth="3" /><circle cx="32" cy="36" r="2" fill="#d9e4e9" /><circle cx="90" cy="25" r="1.5" fill="#d9e4e9" />
          </g>
          <g className="journey-card journey-card--center">
            <rect width="172" height="206" rx="14" fill="url(#journey-sky)" stroke="#e2e6d6" strokeOpacity=".65" />
            <circle cx="119" cy="65" r="29" fill="#f5dbab" /><path d="M0 146L61 72L172 163V206H0Z" fill="#234b50" /><path d="M51 206L124 113L172 155V206Z" fill="#16383e" /><path d="M38 100L61 72L85 101L63 94Z" fill="#b6c9bf" />
            <rect x="14" y="16" width="43" height="5" rx="2.5" fill="#ecf2e6" fillOpacity=".7" />
          </g>
          <g className="journey-scan"><rect x="113" y="32" width="410" height="220" rx="18" stroke="#a7f5db" strokeOpacity=".5" strokeDasharray="10 7" /><rect className="journey-scan__beam" x="115" y="32" width="75" height="220" fill="url(#journey-beam)" /></g>
          <g className="journey-check"><circle cx="445" cy="202" r="34" fill="#b1e6d0" /><path d="M430 202L441 213L461 190" stroke="#153b30" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" /></g>
          <g className="journey-dots" fill="#a8dfcc"><circle cx="82" cy="113" r="3" /><circle cx="542" cy="83" r="4" /><circle cx="567" cy="226" r="2" /></g>
        </svg>
        <div className="splash-journey__caption" id="journey-description"><strong>{steps[step].subtitle}</strong><p>{steps[step].detail}</p></div>
      </div>
      <div className="splash-journey__steps" role="group" aria-label="Kies een stap in de illustratie">{steps.map((item, index) => <button key={item.title} type="button" aria-label={`0${index + 1} ${item.title}`} aria-pressed={step === index} aria-describedby="journey-description" onFocus={() => setPaused(true)} onClick={() => { setStep(index); setPaused(true); }}><span>0{index + 1}</span><strong>{item.title}</strong><i aria-hidden="true" /></button>)}</div>
      <p className="splash-journey__hint">Interactieve illustratie · kies een stap om te ontdekken</p>
    </section>
  );
}
