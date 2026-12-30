import { useEffect, useRef, useState } from "react";
import { Game, HudState, Settings } from "./game/Game";
import { MENU } from "./game/props";

const STEPS = ["اركب السيارة", "كوخ الشاي", "شاي الكرك", "القيادة إلى جربيب", "تجهيز المخيم", "وصول الصديق", "طلب الطعام"];
const stepIndex = (p: number) => (p <= 0 ? 0 : p <= 2 ? 1 : p <= 4 ? 2 : p === 5 ? 3 : p === 6 ? 4 : p <= 8 ? 5 : 6);

const TECH: [string, string, string][] = [
  ["الخامات (Textures)", "ON", "أسفلت وجص ورمل وجلد وقماش وإطارات بخامات إجرائية عالية الدقة"],
  ["خرائط النورمال (Normal Maps)", "ON", "تفاصيل دقيقة على الطرق والجدران والرمال وحبيبات الطلاء وبروز الإطارات"],
  ["خرائط الخشونة (Roughness Maps)", "ON", "لمعان مختلف لكل مادة: أسفلت خشن، طلاء لامع، مسارات إطارات مصقولة، جلد وقماش"],
  ["سماء HDRI", "ON", "سماء فيزيائية مع سحب حيّة تُلتقط كخريطة HDR وتُحوَّل إلى إضاءة بيئية (PMREM)"],
  ["الظلال الناعمة (Soft Shadows)", "ON", "خريطة ظلال 4096 مع حواف شبه ظليّة ناعمة تتبع الشمس والسيارة"],
  ["الانعكاسات (Reflections)", "ON", "انعكاس السماء والسحب على الزجاج والطلاء والكروم، وطرق مبتلّة عاكسة أثناء المطر"],
  ["الجزيئات (Particles)", "ON", "دخان الإطارات، غبار الرمال، رذاذ الماء، عادم، شرر الاصطدام، مطر وآثار إطارات دائمة"],
  ["الإضاءة الحجمية (Volumetric)", "ON", "أشعة الشمس في الشاشة + حزم المصابيح الأمامية الحجمية + غبار مضاء"],
  ["ضبابية الحركة (Motion Blur)", "ON", "ضبابية شعاعية مع السرعة وضبابية دوران الكاميرا"],
  ["تدرج الألوان (Color Grading)", "ON", "ظلال مائلة للأزرق ومناطق مضيئة دافئة، تباين وتشبّع يتغيران مع الوقت والطقس"],
  ["مواد PBR فيزيائية", "ON", "طلاء معدني بطبقة لاكيه، فولاذ مصقول، قماش، جلد، زجاج"],
  ["نسخ GPU (Instancing)", "ON", "كل فيلا ونافذة ونخلة وعمود إنارة هي InstancedMesh"],
  ["تعقب الأشعة (تقريبي)", "APPROX", "مسابير بيئة حيّة وإضاءة مُسيَّرة بالأشعة (المتصفح لا يدعم تعقب الأشعة بالعتاد)"],
  ["القياس الجبري (IK)", "ON", "يدان على المقود بحركة تبديل اليدين، أقدام على الدواسات، كوب وصينية"],
  ["تشتت رايلي", "ON", "نموذج جوي للسماء مع احمرار الغروب"],
  ["الانبعاث (Emission)", "ON", "عدادات، مصابيح، نوافذ، لافتة نيون، شاشة الراديو"],
  ["الرباعيات (Quaternions)", "ON", "دوران ناعم للسيارة والكاميرا والشخصية"],
  ["ACES Tone Mapping", "ON", "خط HDR سينمائي"],
];

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const GEAR: Record<string, string> = { N: "ن", R: "ع", P: "ن" };

const KEYS: [string, string][] = [
  ["W A S D", "المشي / القيادة"], ["Shift", "الجري"], ["الفأرة", "النظر حولك"], ["E", "تفاعل (الباب، الصندوق، الأغراض)"], ["F", "النزول من السيارة / الوقوف"],
  ["مسافة", "فرامل اليد (انزلاق)"], ["C", "كاميرا داخلية / خارجية"], ["1 / 2", "الإشارة بإصبع أو إصبعين"], ["L", "الأضواء الأمامية"], ["H", "البوق"],
  ["T", "اتصل بصديقك"], ["O", "اطلب الطعام"], ["[ ]", "تغيير وقت اليوم"], ["J", "تشغيل / إيقاف المطر"], ["P / Esc", "إيقاف مؤقت والإعدادات"],
  ["R", "تشغيل / إيقاف الراديو"], ["U", "إيقاف الأغنية مؤقتاً / استكمالها"], ["N / B", "الأغنية التالية / السابقة"], ["+ / −", "مستوى صوت الراديو"], ["Q", "لوحة الراديو وقائمة الأغاني"],
];

function Btn({ onClick, children, className = "", title }: { onClick: () => void; children: React.ReactNode; className?: string; title?: string }) {
  return <button title={title} onMouseDown={(e) => e.stopPropagation()} onClick={onClick} className={"rounded-full transition active:scale-95 " + className}>{children}</button>;
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [hud, setHud] = useState<HudState | null>(null);
  const [paused, setPaused] = useState(false);
  const [settings, setSettings] = useState<Settings>({ quality: "high", motionBlur: true, godRays: true, bloom: true, shadows: true, timeScale: 1, particles: true, rain: true, grade: true });
  const [order, setOrder] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let g: Game | null = null;
    const id = setTimeout(() => {
      try {
        g = new Game(canvasRef.current!);
        gameRef.current = g;
        g.onHud = (h) => { setHud(h); };
        g.attachMinimap(mapRef.current);
        setLoading(false);
        (window as unknown as { __game: Game }).__game = g;
        document.fonts?.load("bold 24px Cairo").then(() => { if (g?.hero.headUnit) g.hero.headUnit.last = ""; });
      } catch (e) {
        console.error(e);
        setError(String(e));
        setLoading(false);
      }
    }, 60);
    const t = setInterval(() => setPaused(!!gameRef.current?.paused), 150);
    return () => { clearTimeout(id); clearInterval(t); g?.dispose(); };
  }, []);

  const start = () => { gameRef.current?.start(); };
  const upd = (patch: Partial<Settings>) => {
    const s = { ...settings, ...patch };
    setSettings(s);
    const g = gameRef.current; if (!g) return;
    g.settings = s; g.applySettings();
  };
  const resume = () => { const g = gameRef.current; if (g) { g.paused = false; g.canvas.requestPointerLock?.(); } };
  const submitOrder = () => {
    const ids: string[] = [];
    Object.entries(order).forEach(([k, n]) => { for (let i = 0; i < n; i++) ids.push(k); });
    gameRef.current?.story.order(ids);
    setOrder({});
  };
  const total = Object.entries(order).reduce((s, [k, n]) => s + (MENU.find((m) => m.id === k)?.price ?? 0) * n, 0);

  const g = gameRef.current;
  const radio = g?.radio;
  const started = hud?.started;
  const bars = hud?.letterbox;
  const night = hud?.night ?? 0;
  const rs = hud?.radio;
  const inCar = hud?.mode === "drive";

  const RadioBtns = ({ big = false }: { big?: boolean }) => (
    <div className="flex items-center gap-2 ltr">
      <Btn title="السابقة (B)" onClick={() => radio?.prev()} className={(big ? "w-11 h-11 text-lg" : "w-8 h-8 text-sm") + " bg-white/10 hover:bg-white/20"}>⏮</Btn>
      <Btn title="تشغيل / إيقاف مؤقت (U)" onClick={() => radio?.playPause()} className={(big ? "w-14 h-14 text-2xl" : "w-9 h-9") + " bg-amber-400 hover:bg-amber-300 text-black font-bold"}>{rs?.playing ? "❚❚" : "▶"}</Btn>
      <Btn title="التالية (N)" onClick={() => radio?.next()} className={(big ? "w-11 h-11 text-lg" : "w-8 h-8 text-sm") + " bg-white/10 hover:bg-white/20"}>⏭</Btn>
    </div>
  );

  return (
    <div dir="rtl" className="fixed inset-0 overflow-hidden bg-black text-white select-none" style={{ fontFamily: "'Cairo', 'Segoe UI', Tahoma, system-ui, sans-serif" }}>
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full block" />

      {/* cinematic bars */}
      <div className="pointer-events-none absolute left-0 right-0 top-0 bg-black transition-all duration-700" style={{ height: bars ? "11vh" : 0 }} />
      <div className="pointer-events-none absolute left-0 right-0 bottom-0 bg-black transition-all duration-700" style={{ height: bars ? "11vh" : 0 }} />

      {loading && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#120c08]">
          <div className="text-center">
            <div className="text-sm text-amber-300/70">جارٍ التحميل</div>
            <div className="mt-2 text-3xl font-light">نبني حيّ السعادة…</div>
            <div className="mt-4 text-xs text-white/40">توليد الخامات وخرائط النورمال والخشونة</div>
          </div>
        </div>
      )}
      {error && <div className="absolute inset-0 flex items-center justify-center bg-black/90 p-10 text-center text-red-300">تعذّر تشغيل WebGL: {error}</div>}

      {/* title */}
      {!loading && !error && !started && (
        <div className="absolute inset-0 flex items-center justify-center overflow-auto" style={{ background: "radial-gradient(ellipse at 70% 60%, rgba(20,10,0,.25), rgba(8,4,0,.84))" }}>
          <div className="max-w-5xl w-full px-8 py-6 grid md:grid-cols-[1.05fr_1fr] gap-10 items-center">
            <div>
              <div className="text-xs tracking-wide text-amber-300/80">صلالة · ظفار · سلطنة عُمان</div>
              <h1 className="mt-3 text-6xl md:text-7xl font-bold leading-tight">السعادة</h1>
              <div className="text-2xl md:text-3xl font-light text-amber-200/90 mt-1">محاكاة الحياة</div>
              <p className="mt-5 text-white/75 leading-loose max-w-md">
                اخرج من فيلّتك، وافتح باب نيسان صني الفضية، وانطلق على الطريق المزدوج الجديد إلى
                <b className="text-amber-200"> كوخ الشاي</b>. أشر بأصابعك لتطلب الكرك، ثم تابع إلى
                <b className="text-amber-200"> جربيب السعادة</b>، أنزل الأغراض من الصندوق وجهّز مخيمك مع الغروب. اتصل بصديقك، واطلب العشاء — وشغّل الراديو في الطريق.
              </p>
              <button onClick={start} className="mt-8 px-10 py-3 rounded-full bg-amber-400 text-black font-bold text-lg hover:bg-amber-300 transition shadow-[0_0_40px_rgba(251,191,36,.35)]">ابدأ · 3:45 عصراً</button>
              <div className="mt-3 text-xs text-white/45">الأفضل على متصفح سطح المكتب مع بطاقة رسوميات · انقر على اللعبة لالتقاط الفأرة</div>
            </div>
            <div className="bg-black/45 backdrop-blur-md rounded-2xl p-5 border border-white/10">
              <div className="text-sm text-amber-300/90 mb-3 font-semibold">أزرار التحكم</div>
              <div className="grid grid-cols-[auto_1fr] gap-y-1.5 gap-x-4 text-sm items-center">
                {KEYS.map(([k, v]) => (
                  <div key={k} className="contents"><span className="ltr font-mono text-amber-200 text-xs bg-white/10 rounded px-2 py-0.5 w-fit text-center">{k}</span><span className="text-white/75">{v}</span></div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* HUD */}
      {started && hud && (
        <>
          <div className="absolute right-5 top-5 w-80 max-w-[42vw]" style={{ top: bars ? "13vh" : undefined }}>
            <div className="bg-black/45 backdrop-blur-md rounded-xl p-3.5 border border-white/10">
              <div className="text-[11px] text-amber-300/80 font-semibold">المهمة</div>
              <div className="mt-1 text-lg font-semibold leading-snug">{hud.objective}</div>
              {hud.sub && <div className="mt-1 text-xs text-white/65 leading-relaxed">{hud.sub}</div>}
              {hud.dist >= 0 && <div className="mt-2 text-xs text-amber-200">◎ <span className="ltr inline-block">{hud.dist}</span> م</div>}
              <div className="mt-3 flex gap-1">
                {STEPS.map((s, i) => <div key={s} title={s} className="h-1 flex-1 rounded-full" style={{ background: i < stepIndex(hud.phase) ? "#fbbf24" : i === stepIndex(hud.phase) ? "rgba(251,191,36,.55)" : "rgba(255,255,255,.18)" }} />)}
              </div>
              <div className="mt-1 text-[11px] text-white/50">{STEPS[stepIndex(hud.phase)]}</div>
              {hud.phase >= 6 && hud.phase < 8 && <div className="mt-2 text-xs text-white/70">أغراض المخيم: <b className="text-amber-200">{hud.items}/{hud.itemsTotal}</b> {hud.carrying && <span>· تحمل: {hud.carrying}</span>}</div>}
              {hud.orderStatus && <div className="mt-2 text-xs text-orange-300">🛵 {hud.orderStatus}</div>}
            </div>
          </div>

          <div className="absolute left-5 top-5 flex flex-col items-start gap-2" style={{ top: bars ? "13vh" : undefined }}>
            <div className="bg-black/45 backdrop-blur-md rounded-full px-4 py-1.5 border border-white/10 text-sm flex items-center gap-2">
              <span>{hud.rain > 0.3 ? "🌧️" : night > 0.6 ? "🌙" : hud.hourF > 17 ? "🌇" : "☀️"}</span><span className="font-mono">{hud.time}</span>
              <span className="text-white/45 text-xs ltr">{hud.fps} fps</span>
            </div>
            <canvas ref={mapRef} width={220} height={220} className="rounded-full border-2 border-white/25 shadow-xl w-[150px] h-[150px]" />
          </div>

          {inCar && (
            <div className="absolute left-6 bottom-6 text-left ltr" style={{ bottom: bars ? "13vh" : undefined }}>
              <div className="flex items-end gap-3">
                <div className="text-6xl font-light tabular-nums leading-none">{hud.speed}<span className="text-sm text-white/55 ml-1">كم/س</span></div>
              </div>
              <div className="mt-2 h-1.5 w-56 rounded-full bg-white/15 overflow-hidden"><div className="h-full rounded-full" style={{ width: `${Math.min(100, (hud.rpm / 7000) * 100)}%`, background: hud.rpm > 5800 ? "#ef4444" : "#fbbf24" }} /></div>
              <div dir="rtl" className="mt-1 text-xs text-white/65">
                الترس <b className="text-amber-200">{GEAR[hud.gear] ?? hud.gear}</b> · {hud.viewMode} · {hud.headlights ? "الأضواء مضاءة" : "الأضواء مطفأة"} · {hud.surface === "asphalt" ? (hud.wet > 0.3 ? "أسفلت مبتل" : "أسفلت") : hud.surface === "track" ? "طريق ترابي" : "رمال"}
              </div>
            </div>
          )}

          {/* mini radio widget */}
          {inCar && rs && (
            <div className="absolute right-5 bottom-5 w-[310px] bg-black/50 backdrop-blur-md rounded-2xl border border-white/10 p-3" style={{ bottom: bars ? "13vh" : undefined }}>
              <div className="flex items-center justify-between text-[11px] text-amber-300/90"><span>📻 راديو السيارة</span><span className="text-white/45">Q للقائمة · R للتشغيل</span></div>
              <div className="mt-1 text-sm font-semibold truncate">{!rs.on ? "الراديو متوقف" : rs.loading ? "جارٍ تجهيز الأغنية…" : rs.title || "لا توجد أغانٍ"}</div>
              <div className="mt-2 flex items-center justify-between gap-3">
                <Btn title="تشغيل / إيقاف الراديو (R)" onClick={() => radio?.togglePower()} className={"w-9 h-9 " + (rs.on ? "bg-emerald-500 text-black" : "bg-white/10")}>⏻</Btn>
                <RadioBtns />
                <input type="range" min={0} max={100} value={Math.round(rs.vol * 100)} onChange={(e) => radio?.setVolume(+e.target.value / 100, false)} onMouseDown={(e) => e.stopPropagation()} className="radio-range w-20 ltr" title="مستوى الصوت" />
              </div>
            </div>
          )}

          {hud.prompt && !hud.menuOpen && (
            <div className="absolute left-1/2 -translate-x-1/2 bottom-[17%] flex items-center gap-3 bg-black/55 backdrop-blur-md rounded-full pr-2 pl-6 py-2 border border-amber-300/30">
              <span className="ltr min-w-9 h-9 px-2 rounded-full bg-amber-400 text-black font-bold flex items-center justify-center text-sm">{hud.promptKey}</span>
              <span className="text-base">{hud.prompt}</span>
            </div>
          )}

          {hud.toast && (
            <div className="absolute left-1/2 -translate-x-1/2 bottom-[7%] max-w-2xl text-center px-6" style={{ bottom: bars ? "13vh" : undefined }}>
              <div className="inline-block bg-black/55 backdrop-blur-sm rounded-lg px-5 py-2.5 text-[17px] leading-relaxed" style={{ textShadow: "0 1px 4px #000" }}>
                {hud.toast.who && <b className="text-amber-300 ml-2">{hud.toast.who}:</b>}{hud.toast.text}
              </div>
            </div>
          )}

          {hud.finger > 0 && <div className="absolute left-1/2 top-[22%] -translate-x-1/2 text-8xl drop-shadow-[0_0_30px_rgba(0,0,0,.6)]">{hud.finger === 1 ? "☝️" : "✌️"}</div>}

          {!hud.locked && !paused && !hud.menuOpen && !hud.radioPanel && (
            <div className="absolute left-1/2 -translate-x-1/2 top-3 text-xs bg-black/50 px-3 py-1 rounded-full text-white/75">انقر على المشهد لالتقاط الفأرة · P للإعدادات · Q للراديو</div>
          )}
        </>
      )}

      {/* radio panel */}
      {hud?.radioPanel && rs && radio && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/60 backdrop-blur-sm" onMouseDown={(e) => e.stopPropagation()}>
          <div className="w-[min(760px,94vw)] max-h-[90vh] overflow-hidden flex flex-col bg-[#101418]/95 rounded-3xl border border-cyan-300/20 shadow-2xl">
            <div className="p-5 flex items-center justify-between border-b border-white/10">
              <div><div className="text-[11px] text-cyan-300/80 font-semibold">راديو السيارة</div><div className="text-2xl font-bold">قائمة التشغيل</div></div>
              <Btn onClick={() => g?.toggleRadioPanel(false)} className="w-10 h-10 bg-white/10 hover:bg-white/20 text-lg" title="إغلاق (Q)">✕</Btn>
            </div>
            <div className="p-5 grid md:grid-cols-[1fr_1.1fr] gap-5 overflow-hidden">
              <div>
                <div className="rounded-2xl p-4 border border-cyan-300/20" style={{ background: "linear-gradient(160deg,#07202c,#03090d)" }}>
                  <div className="text-xs text-cyan-300">{!rs.on ? "متوقف" : rs.loading ? "جارٍ التجهيز…" : rs.playing ? "▶ يعمل الآن" : "❚❚ متوقف مؤقتاً"}</div>
                  <div className="mt-1 text-xl font-bold leading-snug min-h-[3.2rem]">{rs.title || "لا توجد أغانٍ"}</div>
                  <div className="text-sm text-white/55">{rs.artist}</div>
                  <div className="mt-4 h-2 rounded-full bg-white/10 overflow-hidden cursor-pointer" dir="rtl" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); radio.seek((r.right - e.clientX) / r.width); }}>
                    <div className="h-full bg-cyan-300" style={{ width: `${rs.dur ? (rs.pos / rs.dur) * 100 : 0}%` }} />
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-white/50 ltr"><span>{fmt(rs.pos)}</span><span>{rs.dur ? fmt(rs.dur) : "--:--"}</span></div>
                </div>
                <div className="mt-4 flex items-center justify-center gap-4">
                  <Btn title="تشغيل / إيقاف الراديو (R)" onClick={() => radio.togglePower()} className={"w-12 h-12 text-xl " + (rs.on ? "bg-emerald-500 text-black" : "bg-white/10")}>⏻</Btn>
                  <RadioBtns big />
                </div>
                <div className="mt-5 flex items-center gap-3">
                  <span className="text-lg">🔈</span>
                  <input type="range" min={0} max={100} value={Math.round(rs.vol * 100)} onChange={(e) => radio.setVolume(+e.target.value / 100, false)} className="radio-range flex-1 ltr" />
                  <span className="text-lg">🔊</span><span className="w-9 text-center text-sm ltr">{Math.round(rs.vol * 100)}%</span>
                </div>
                <div className="mt-2 text-[11px] text-white/40 leading-relaxed">صوت الراديو مستقل عن المحرك والطريق والمؤثرات، ويخفت ويتحشرج عند الابتعاد عن السيارة أو فتح النافذة.</div>
              </div>
              <div className="flex flex-col min-h-0">
                <div className="text-xs text-white/50 mb-2">{rs.count} أغنية · {radio.tracks.some((t) => t.fromFolder && t.artist === "من مجلد الموسيقى") ? "من مجلد الموسيقى src/music" : radio.tracks.every((t) => !t.fromFolder) ? "مقطوعات مدمجة (المجلد src/music فارغ)" : "قائمة مخصصة"}</div>
                <div className="scroll-thin overflow-auto max-h-[44vh] space-y-1.5 pl-1">
                  {radio.tracks.map((t, i) => (
                    <button key={t.id} onClick={() => radio.select(i)} className={"w-full text-right rounded-xl px-3 py-2 flex items-center gap-3 transition " + (i === rs.index ? "bg-cyan-400/15 border border-cyan-300/40" : "bg-white/5 hover:bg-white/10 border border-transparent") + (t.bad ? " opacity-40 line-through" : "")}>
                      <span className="w-6 text-center text-xs text-white/40 ltr">{i + 1}</span>
                      <span className="flex-1 min-w-0"><span className="block text-sm font-semibold truncate">{t.title}</span><span className="block text-[11px] text-white/45 truncate">{t.artist}</span></span>
                      {i === rs.index && rs.on && <span className="text-cyan-300 text-sm">{rs.playing ? "♪" : "❚❚"}</span>}
                    </button>
                  ))}
                </div>
                <input ref={fileRef} type="file" accept="audio/*" multiple hidden onChange={(e) => { if (e.target.files) radio.addFiles(e.target.files); e.target.value = ""; }} />
                <Btn onClick={() => fileRef.current?.click()} className="mt-3 py-2 bg-white/10 hover:bg-white/15 text-sm">＋ إضافة أغانٍ من جهازك</Btn>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* order menu */}
      {hud?.menuOpen && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/55 backdrop-blur-sm">
          <div className="w-[440px] max-w-[94vw] bg-[#17120d]/95 rounded-2xl border border-orange-400/30 p-6 shadow-2xl">
            <div className="flex items-center justify-between"><div><div className="text-[11px] text-orange-300 font-semibold">ظفار إيتس</div><div className="text-2xl font-bold">اطلب إلى مخيمك</div></div><div className="text-4xl">🛵</div></div>
            <div className="mt-4 space-y-2">
              {MENU.map((m) => (
                <div key={m.id} className="flex items-center justify-between bg-white/5 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-3"><span className="text-2xl">{m.emoji}</span><div><div className="text-sm">{m.name}</div><div className="text-xs text-white/50"><span className="ltr inline-block">{m.price.toFixed(3)}</span> ر.ع</div></div></div>
                  <div className="flex items-center gap-2">
                    <button onClick={() => setOrder((o) => ({ ...o, [m.id]: Math.min(3, (o[m.id] ?? 0) + 1) }))} className="w-7 h-7 rounded-full bg-orange-500 hover:bg-orange-400 text-black font-bold">+</button>
                    <span className="w-4 text-center tabular-nums">{order[m.id] ?? 0}</span>
                    <button onClick={() => setOrder((o) => ({ ...o, [m.id]: Math.max(0, (o[m.id] ?? 0) - 1) }))} className="w-7 h-7 rounded-full bg-white/10 hover:bg-white/20">−</button>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-4 flex items-center justify-between"><span className="text-white/60 text-sm">الإجمالي</span><b className="text-xl text-orange-300"><span className="ltr inline-block">{total.toFixed(3)}</span> ر.ع</b></div>
            <div className="mt-4 flex gap-3">
              <button disabled={total === 0} onClick={() => { submitOrder(); gameRef.current?.canvas.requestPointerLock?.(); }} className="flex-1 py-2.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-black font-bold disabled:opacity-40">تأكيد الطلب</button>
              <button onClick={() => { gameRef.current?.story.closeMenu(); gameRef.current?.canvas.requestPointerLock?.(); }} className="flex-1 py-2.5 rounded-lg bg-white/10 hover:bg-white/15">إلغاء</button>
            </div>
          </div>
        </div>
      )}

      {/* pause + settings */}
      {paused && started && (
        <div className="absolute inset-0 bg-black/75 backdrop-blur-md overflow-auto scroll-thin">
          <div className="max-w-5xl mx-auto p-8 grid md:grid-cols-2 gap-8">
            <div>
              <div className="text-sm text-amber-300 font-semibold">إيقاف مؤقت</div>
              <h2 className="text-3xl font-bold mb-5">الرسوميات والإعدادات</h2>
              <div className="space-y-3 text-sm">
                <div className="flex items-center justify-between"><span>جودة الرسوميات</span>
                  <div className="flex gap-1">{([["low", "منخفضة"], ["medium", "متوسطة"], ["high", "عالية"]] as const).map(([q, l]) => <button key={q} onClick={() => upd({ quality: q })} className={"px-3 py-1 rounded-full text-xs " + (settings.quality === q ? "bg-amber-400 text-black font-bold" : "bg-white/10")}>{l}</button>)}</div></div>
                {([["motionBlur", "ضبابية الحركة"], ["godRays", "الإضاءة الحجمية (أشعة الشمس)"], ["bloom", "التوهّج (Bloom)"], ["shadows", "الظلال الحيّة الناعمة"], ["particles", "الجزيئات (دخان، غبار، شرر، آثار الإطارات)"], ["rain", "تأثيرات المطر والطرق المبتلّة"], ["grade", "تدرج الألوان السينمائي"]] as const).map(([k, label]) => (
                  <label key={k} className="flex items-center justify-between cursor-pointer"><span>{label}</span>
                    <input type="checkbox" checked={settings[k]} onChange={(e) => upd({ [k]: e.target.checked } as Partial<Settings>)} className="accent-amber-400 w-4 h-4" /></label>
                ))}
                <div className="flex items-center justify-between"><span>الطقس</span>
                  <div className="flex gap-1">{([[0, "صافٍ"], [1, "ماطر"]] as const).map(([v, l]) => <button key={v} onClick={() => { if (gameRef.current) gameRef.current.rainTarget = v; }} className={"px-3 py-1 rounded-full text-xs " + ((hud?.rain ?? 0) > 0.5 === (v === 1) ? "bg-amber-400 text-black font-bold" : "bg-white/10")}>{l}</button>)}</div></div>
                <div className="flex items-center justify-between"><span>سرعة الوقت</span>
                  <div className="flex gap-1">{[0, 1, 3, 8].map((t) => <button key={t} onClick={() => upd({ timeScale: t })} className={"px-3 py-1 rounded-full text-xs " + (settings.timeScale === t ? "bg-amber-400 text-black font-bold" : "bg-white/10")}>{t === 0 ? "إيقاف" : "×" + t}</button>)}</div></div>
                {rs && <div className="flex items-center justify-between"><span>صوت الراديو</span><input type="range" min={0} max={100} value={Math.round(rs.vol * 100)} onChange={(e) => radio?.setVolume(+e.target.value / 100, false)} className="radio-range w-40 ltr" /></div>}
              </div>
              <div className="mt-8 flex gap-3">
                <button onClick={resume} className="px-8 py-2.5 rounded-full bg-amber-400 text-black font-bold">استكمال اللعب</button>
                <button onClick={() => { if (gameRef.current) { gameRef.current.paused = false; gameRef.current.toggleRadioPanel(true); } }} className="px-6 py-2.5 rounded-full bg-white/10 hover:bg-white/15">📻 الراديو</button>
              </div>
              <div className="mt-3 text-xs text-white/45">M لكتم المؤثرات الصوتية (لا يؤثر على الراديو)</div>
              <div className="mt-6 text-sm text-amber-300 font-semibold mb-2">أزرار التحكم</div>
              <div className="grid grid-cols-[auto_1fr] gap-y-1 gap-x-3 text-xs items-center">
                {KEYS.map(([k, v]) => <div key={k} className="contents"><span className="ltr font-mono text-amber-200 bg-white/10 rounded px-1.5 py-0.5 w-fit">{k}</span><span className="text-white/65">{v}</span></div>)}
              </div>
            </div>
            <div>
              <div className="text-sm text-amber-300 font-semibold mb-3">خط المعالجة الرسومية</div>
              <div className="space-y-1.5">
                {TECH.map(([n, s, d]) => (
                  <div key={n} className="bg-white/5 rounded-lg px-3 py-1.5">
                    <div className="flex items-center justify-between text-sm"><span>{n}</span><span className={"text-[10px] px-2 py-0.5 rounded-full " + (s === "ON" ? "bg-emerald-400/20 text-emerald-300" : "bg-amber-400/20 text-amber-300")}>{s === "ON" ? "مُفعَّل" : "تقريبي"}</span></div>
                    <div className="text-[11px] text-white/50 leading-relaxed">{d}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
