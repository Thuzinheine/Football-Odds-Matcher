# ⚽ Football Odds Matcher

**ဘော်လုံးပွဲ ကြေးတိုက်စစ်စနစ်** — Local ကြေးစာရွက် (ကြေးရိုက်စာရွက်) နှင့် Online Website ကြေးများကို
AI ဖြင့် ဖတ်ပြီး တိုက်စစ်စစ်ဆေးပေးသော စနစ်။

ပုံ သို့မဟုတ် စာသား တင်လိုက်ရုံဖြင့် ကြေးဇယားကို အလိုအလျောက် ဖတ်ပေးပြီး
Home/Away နှစ်ဖက်လုံး၏ **Handicap**, **Body 1**, **Body 2**, **G ↑**, **G ↓** ကို သီးသန့် ကော်လံများအဖြစ် ခွဲထုတ်ပြပေးသည်။
ထို့နောက် ကြေးပြောင်းလဲမှုများကို ခြေရာခံပြီး နှစ်ဖက် ကြေးကို တိုက်စစ်နိုင်သည်။

---

## ✨ အင်္ဂါရပ်များ

| အင်္ဂါရပ် | ရှင်းလင်းချက် |
|---|---|
| 🔍 **AI ဖြင့် စာရွက်ဖတ်ခြင်း** | ကြေးစာရွက်/Website screenshot ကို ပုံတင်ရုံဖြင့် ဇယားအဖြစ် ပြောင်းပေးသည် |
| 📊 **ခွဲထုတ်ထားသော ကော်လံများ** | `G ↑ \| Body 1 \| Body 2 \| G ↓` — စာရွက်ရိုက်ပုံအတိုင်း ဘယ်→ညာ |
| ↑ **အပေါ်အသင်း မှတ်သားခြင်း** | `↑` က ဘယ်အသင်းဘက်တွင် ကြေးရှိသည်ကို ပြသည် (အသင်းနာမည် ဘယ်ဘက်တွင်) |
| 💰 **ကြေးပြောင်းလဲမှု ခြေရာခံခြင်း** | "မူလကြေး သိမ်းမည်" → ပြန်စကန် → ပြောင်းသွားသော ကြေးကို ခြစ်ပြီး အနီဖြင့် ပြ |
| ⚡ **Scan Speed ရွေးချယ်မှု** | `fast` / `balanced` / `accurate` — အမြန်နှုန်းနှင့် တိကျမှု ချိန်ညှိနိုင်သည် |
| 🔁 **Model Fallback** | Model တစ်ခု မရရင် နောက်တစ်ခုသို့ အလိုအလျောက် ကူးပြောင်း (parallel hedging) |
| 🌓 **Dark / Light Theme** | အလင်းရောင် အခြေအနေအလိုက် ပြောင်းနိုင်သည် |
| 🌐 **ဘာသာစကား ၂ မျိုး** | မြန်မာ / English |
| 💾 **Browser တွင် သိမ်းဆည်းမှု** | ဇယား၊ ကြေးမှတ်တမ်း၊ Settings များ localStorage တွင် ကျန်သည် |
| 🔐 **Local-first** | ကြေးဒေတာများ server/database သို့ မသိမ်းပါ |

---

## 📋 ကြေးစာရွက် ဖတ်နည်း

စာရွက်ပေါ်ရှိ ကော်လံများကို **ဘယ်မှ ညာ** ဖတ်ပါ —

```
┌──────────┬──────────┬──────────┬──────────────┬──────────┬──────────┬──────────┐
│  G ↑     │  Body 1  │  Home    │  Away        │  Body 2  │  G ↓     │
├──────────┼──────────┼──────────┼──────────────┼──────────┼──────────┼──────────┤
│  3 -50   │  1 -70   │  အယ်ခမာ  │  ↑စတမ်းဂရုပ်  │  1 +50   │  3 +30   │
└──────────┴──────────┴──────────┴──────────────┴──────────┴──────────┴──────────┘
```

### အဓိက စည်းမျဉ်းများ

1. **`↑` က အပေါ်အသင်း** — အသင်းနာမည်၏ **ဘယ်ဘက်** တွင် ရှိသည်။
   အထက်ပါဥပမာတွင် `အယ်ခမာ` သည် အပေါ်အသင်း၊ `စတမ်းဂရုပ်` သည် အောက်အသင်း ဖြစ်သည်။
2. **Body 2** က `↑` ရှိသော အောက်အသင်း (`စတမ်းဂရုပ်`) ၏ ကြေး ဖြစ်သည်။
3. **`G ↑`** (စာရွက် ဘယ်ဘက်ဆုံး) က **အပေါ်အသင်း** (`အယ်ခမာ`) ၏ ဂိုးလိုင်း ဖြစ်သည်။
4. **`G ↓`** (စာရွက် ညာဘက်ဆုံး) က **အောက်အသင်း** (`စတမ်းဂရုပ်`) ၏ ဂိုးလိုင်း ဖြစ်သည်။
5. **`Body 1`** က အောက်အသင်း၏ Handicap ဖြစ်သည်။
6. ဤစာရွက်တွင် **Over / Under ကော်လံ မရှိပါ**။

### ကြေးပြောင်းလဲမှု (ည ၅:၃၀ ကျော်ပြီးနောက်)

- **အနီရောင်** = ကြေးအသစ်
- **ခြစ်ထားသော အနက်ရောင်** = ကြေးမူလ (အပြောင်းအလဲမတိုင်မီ)

---

## 🚀 စတင်အသုံးပြုခြင်း

### လိုအပ်ချက်များ

- **Node.js 18+** ([nodejs.org](https://nodejs.org) မှ ရယူပါ)
- **Gemini API Key** ([aistudio.google.com](https://aistudio.google.com/apikey) မှ အခမဲ့ ရယူနိုင်သည်)

### ၁။ Dependency များ ထည့်သွင်းခြင်း

```bash
npm install
```

### ၂။ API Key သတ်မှတ်ခြင်း

Project folder ထဲတွင် `.env` ဖိုင် တစ်ခု ဖန်တီးပါ (`.env.example` ကို ကူးယူနိုင်သည်) —

```bash
cp .env.example .env
```

`.env` ထဲတွင် သင်၏ key ကို ထည့်ပါ —

```env
GEMINI_API_KEY="your-gemini-api-key-here"
```

> 💡 **UI မှလည်း ထည့်နိုင်သည်** — App ဖွင့်ပြီး **Settings → Gemini API Key** တွင်
> key ထည့်၍ သိမ်းဆည်းနိုင်သည်။ ဤနည်းဖြင့် ထည့်လျှင် `.env` မလိုပါ။

### ၃။ အလုပ်လုပ်အောင် Run လုပ်ခြင်း

```bash
npm run dev
```

ထို့နောက် **http://localhost:3000** ကို browser တွင် ဖွင့်ပါ။

---

## 📜 အသုံးပြုနိုင်သော Command များ

| Command | လုပ်ဆောင်ချက် |
|---|---|
| `npm run dev` | Development server ကို http://localhost:3000 တွင် ဖွင့်သည် (hot reload) |
| `npm run build` | Production build (`dist/` + `server.js`) ကို ဖန်တီးသည် |
| `npm start` | Production build ကို run သည် (build လုပ်ပြီးနောက်) |
| `npm run lint` | TypeScript type-check (`tsc --noEmit`) |
| `npm run preview` | Vite preview server |
| `npm run clean` | `dist/` နှင့် `server.js` ကို ရှင်းလင်းသည် |

### Production Build

```bash
npm run build
npm start
```

---

## ⚙️ Environment Variables

`.env.example` ကို ကြည့်ပါ။

| Variable | မူလတန်ဖိုး | ရှင်းလင်းချက် |
|---|---|---|
| `GEMINI_API_KEY` | — | **Gemini အသုံးပြုရင် မဖြစ်မနေ လိုသည်** |
| `GEMINI_MODELS` | `gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite,gemini-2.5-flash-lite` | Fallback အစဉ်လိုက် (ပထမ အလုပ်လုပ်သော model ကို သုံး) |
| `SCAN_MODE` | `balanced` | မူလ scan speed (`fast` \| `balanced` \| `accurate`) — UI Settings မှ ပြောင်းနိုင်သည် |
| `SCAN_TIMEOUT_MS` | `75000` | Scan တစ်ခုလုံး၏ အမြင့်ဆုံး အချိန် (model တွေ အားလုံး ပါ) |
| `GEMINI_TIMEOUT_MS` | `60000` | Model တစ်ခုအတွက် အချိန်ကန့်သတ် |
| `SCAN_MODEL_FAILOVER_MS` | `15000` | ဤအချိန်ကျော်လျှင် နောက် model ကို ပြိုင်တွဲ စတင်ခေါ်သည် (အနည်းဆုံး 5000) |
| `SLOW_MODEL_MS` | `15000` | Model တစ်ခု နှေးနေလျှင် နောက်စကန်တွင် ကျော်သည် |
| `OPENROUTER_API_KEY` | — | OpenRouter အသုံးပြုလျှင် သာ |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1/chat/completions` | OpenRouter endpoint |
| `OPENROUTER_MODEL` | `google/gemini-3.8-flash` | OpenRouter model |
| `PORT` | `3000` | Server port |

### ⚡ Scan Speed Preset များ

| Preset | Models | Thinking | အမြန်နှုန်း | အကြံပြုအသုံး |
|---|---|---|---|---|
| `fast` | lite → 3.6 | minimal | ⚡ အမြန်ဆုံး | ကြေးစာရွက် ရှင်းလင်းပြီး ရှိနေရင် |
| `balanced` | lite → 3.6 → 3.8 | minimal | ⚖️ ဟန်ချက် (မူလ) | နေ့စဉ် အသုံးပြုရန် |
| `accurate` | 3.8 → 3.6 → lite | medium | 🎯 တိကျဆုံး | စာရွက် မှုန်ဝါးရင် |

---

## 🗂️ Project Structure

```
football-odds-matcher-&-comparator/
├── src/
│   ├── App.tsx          # UI တစ်ခုလုံး (ဇယား၊ Settings၊ History၊ Theme)
│   ├── main.tsx         # React entry point
│   └── index.css        # Tailwind + global styles
├── server.ts            # Express server + AI (Gemini / OpenRouter) API
├── index.html           # HTML entry (meta tags, title)
├── vite.config.ts       # Vite + Tailwind config
├── tsconfig.json
├── .env.example         # Environment variable နမူနာ
└── package.json
```

### API Endpoints

| Method | Path | ရှင်းလင်းချက် |
|---|---|---|
| `GET` | `/api/health` | Server အနေအထား + key ရှိ/မရှိ စစ်ဆေးခြင်း |
| `POST` | `/api/test-connection` | API key တရားဝင်/မဝင် စမ်းသပ်ခြင်း |
| `POST` | `/api/scan-sheet` | ကြေးစာရွက် ပုံ/စာသား ဖတ်ပြီး ဇယားဒေတာ ပြန်ပေးခြင်း |
| `POST` | `/api/compare-scanned` | Local နှင့် Online ကြေး တိုက်စစ်ခြင်း |

---

## 📖 အသုံးပြုပုံ — အဆင့်ဆင့်

### ၁။ ကြေးစာရွက် ဖတ်ခြင်း

1. **Scan Result** tab ကို ဖွင့်ပါ
2. **Local Baseline** (ကြေးစာရွက်) သို့မဟုတ် **Online Website** ကို ရွေးပါ
3. ပုံ တင်ပါ သို့မဟုတ် စာသား ရိုက်ထည့်ပါ
4. **Scan** ကို နှိပ်ပါ
5. ရလာသော ဇယားကို စစ်ဆေးပါ — လိုအပ်ရင် **Edit Mode** ဖွင့်ပြီး ပြင်နိုင်သည်

### ၂။ ကြေးပြောင်းလဲမှု ခြေရာခံခြင်း

1. ကြေးစာရွက် ရိုက်ပြီးချိန် (၅:၃၀ မတိုင်မီ) — **မူလကြေး သိမ်းမည်** ကို နှိပ်ပါ
2. ည ၅:၃၀ ကျော်၊ ကြေးပြောင်းပြီးနောက် — **ပြန်စကန်** လုပ်ပါ
3. ပြောင်းသွားသော ကြေးများက **ခြစ်ထားသော မူလကြေး + အနီရောင် ကြေးအသစ်** အဖြစ် အလိုအလျောက် ပြပါမည်

### ၃။ တိုက်စစ်ခြင်း

1. Local နှင့် Online နှစ်ဖက်လုံး စကန်ပြီးပါက
2. **Compare Verified Data** ကို နှိပ်ပါ
3. **Comparison** tab တွင် ကွာဟမှုများကို ကြည့်ပါ

---

## 🔒 လုံခြုံရေး မှတ်ချက်

- **API key များကို Git သို့ မတင်ပါနှင့်**။ `.gitignore` တွင် `.env*` ကို
  ပိတ်ထားပြီး `.env.example` ကိုသာ ခွင့်ပြုထားသည်။
- ကြေးဒေတာများကို **browser ၏ localStorage** တွင်သာ သိမ်းသည်။
  Server သို့မဟုတ် database သို့ မပို့ပါ။
- ဤ app ကို internet သို့ တင်လိုက်ပါက **authentication မပါဝင်ပါ** —
  အများသုံး deploy လုပ်မည်ဆိုလျှင် access control ထည့်ရန် အကြံပြုသည်။

---

## 🛠️ နည်းပညာများ

| အလွှာ | နည်းပညာ |
|---|---|
| Frontend | React 19, Vite 8, Tailwind CSS 4, TypeScript 5.8, lucide-react |
| Backend | Node.js, Express 4, TypeScript (tsx) |
| AI | Google Gemini (`@google/genai`) / OpenRouter |
| Storage | Browser localStorage |

---

## ❗ ပြဿနာ ဖြေရှင်းခြင်း (Troubleshooting)

| ပြဿနာ | ဖြေရှင်းနည်း |
|---|---|
| `GEMINI_API_KEY` မရှိ | `Settings → Gemini API Key` တွင် ထည့်ပါ သို့မဟုတ် `.env` ဖန်တီးပါ |
| Scan က အလွန်နှေး | Settings → **Scan Speed** ကို `fast` သို့ ပြောင်းပါ |
| `G ↓` ကော်လံ ဗလာ | စာရွက်ပုံ မှုန်နေလျှင် `accurate` mode သုံးပါ သို့မဟုတ် ရှင်းလင်းသောပုံ တင်ပါ |
| Model 404 error | `GEMINI_MODELS` တွင် ရှိသေးသော model ကို ရွေးပါ ([model list](https://ai.google.dev/gemini-api/docs/models)) |
| Port 3000 အသုံးပြုနေပြီး | `PORT=3001 npm run dev` သို့မဟုတ် `.env` တွင် `PORT` ပြောင်းပါ |
| ဇယား မမြင်ရ | Browser ကို hard refresh (Ctrl+F5) လုပ်ပါ |

---

## 📄 လိုင်စင်

ဤ project ကို ကိုယ်ပိုင် အသုံးပြုရန် ရည်ရွယ်ထားသည်။
