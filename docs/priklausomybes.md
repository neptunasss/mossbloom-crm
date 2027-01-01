# Nuo ko priklauso sistema

Slaptažodžiai ir raktai čia **nerašomi**. Jie saugomi Railway kintamuosiuose ir slaptažodžių tvarkyklėje.
Stulpelį „Savininko paskyra“ savininkas turi užpildyti pats.

| Paslauga | Kam reikalinga | Nustatymai (Railway kintamieji) | Savininko paskyra |
|---|---|---|---|
| Railway (projektas „zesty-passion“, servisas „mossbloom-crm“) | serveris ir duomenys (`/data`) | `DATA_DIR` | |
| GitHub `neptunasss/mossbloom-crm` | programos kodas; įkėlus į `main` diegiama automatiškai | | |
| WooCommerce parduotuvės (LT, DK, DE, NL, FR, LV, SE) | užsakymai ir produktai | `<PARDUOTUVĖ>_URL`, `_KEY`, `_SECRET` | |
| Domenai ir svetainių priegloba | parduotuvės ir paštas | | |
| Pašto dėžutės (`info@…`) | laiškai CRM viduje | `<PARDUOTUVĖ>_MAIL_PASSWORD` (ir kiti `_MAIL_…`) | |
| Google paslaugų paskyra ir Google lentelė | B2B užsakymai ir išlaidos | `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_KEY`, `GOOGLE_SHEET_ID` | |
| Asmeninis savininko paštas (tik buhalterijai) | sąskaitų paieška | `ACCOUNTING_MAIL_USER` (slaptažodis – iš to paties adreso įšildymo gavėjo arba `ACCOUNTING_MAIL_PASSWORD`) | **neperduodamas** |
| Telegram botas | pranešimai | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | |
| Šaltų laiškų (outreach) domenai ir dėžutės | atskira sistema CRM viduje | `ENCRYPTION_KEY`, `PUBLIC_URL` | |
| Mokėjimų teikėjai parduotuvėse, bankas | pinigai | nustatoma ne CRM | |

Kiti kintamieji: `SESSION_SECRET` (prisijungimo sesijos), `ADMIN_PASSWORD` (naudojamas tik kuriant pirmą paskyrą tuščioje bazėje).

**Svarbu:** `ENCRYPTION_KEY` keisti ar pamesti negalima: be jo neperskaitomi išsaugoti outreach dėžučių slaptažodžiai ir nebeveikia atsisakymo nuorodos. Laikykite jo kopiją slaptažodžių tvarkyklėje.
