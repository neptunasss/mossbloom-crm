# Verslo perdavimas naujam savininkui

## Prieš perdavimą
- [ ] Užpildyta [priklausomybių lentelė](priklausomybes.md).
- [ ] Atsisiųsta šviežia duomenų bazės ir failų kopija, patikrinta, kad atsidaro.
- [ ] Išrepetuotas [atkūrimas](atkurimas.md).
- [ ] Sutvarkyta apžvalgos eilė (neatsakyti laiškai, neklasifikuotos išlaidos, seni sandoriai).
- [ ] Su teisininku ir buhalteriu aptarta, kokius klientų ir finansų duomenis galima perduoti (BDAR).

## Perdavimo dieną
1. Perduoti paskyras iš priklausomybių lentelės: Railway, GitHub, domenai, priegloba, WooCommerce, paštas, Google, Telegram.
2. CRM sukurti naujam savininkui paskyrą su role **Savininkas**.
3. Naujas savininkas išjungia senas paskyras.
4. Pakeisti: WooCommerce raktus, pašto slaptažodžius, Google paslaugos raktą, Telegram botą arba jo raktą, `SESSION_SECRET`. `ENCRYPTION_KEY` **nekeisti** (žr. priklausomybes).
5. Pakeisti rekvizitus sąskaitų nustatymuose (įmonė, PVM kodas, bankas).
6. Atjungti senojo savininko asmeninį Telegram ir el. paštą.
7. Iš Railway pašalinti `ACCOUNTING_MAIL_USER` ir `ACCOUNTING_MAIL_PASSWORD`, iš įšildymo gavėjų – asmeninį Gmail, o senojo savininko buhalterijos duomenis (banko operacijas, dokumentus `/data/bookkeeping`) ištrinti arba neperduoti: tai visos MB Sydzei, ne tik Mossbloom, įrašai.

## Po perdavimo (per savaitę)
- [ ] Gautas bandomasis užsakymas kiekvienoje parduotuvėje.
- [ ] Ateina laiškai ir Telegram pranešimai.
- [ ] Sąskaitoje matyti nauji rekvizitai.
