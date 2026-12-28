# Atsarginės kopijos ir atkūrimas

## Kas kopijuojama
- **Duomenų bazė**: kasdien į `/data/backups/`, laikomos 7 paskutinės. Prieš struktūros pakeitimus daroma papildoma kopija.
- **Įkelti failai** (`/data/uploads`): automatiškai **nekopijuojami**.
- Visos kopijos yra tame pačiame diske kaip ir originalas. Praradus Railway diską dingtų viskas.

## Ką daryti reguliariai (kartą per savaitę, savininkas)
1. Prisijungus prie CRM atidaryti `/api/admin/backups/db`: atsisiųs visa duomenų bazė.
2. Failą laikyti saugioje vietoje ne Railway. Jame yra klientų duomenys.
3. Failų kopija (šis būdas dar neišbandytas):
   `railway ssh -- "tar czf - -C /data uploads | base64" > uploads.b64`, tada iškoduoti (`base64 -d uploads.b64 > uploads.tar.gz`).

## Atkurti duomenų bazę (dar neišrepetuota)
1. Pasirinkti kopiją: `railway ssh -- "ls -l /data/backups"`.
2. Dabartinę bazę atidėti ir įdėti kopiją (pakeisti `KOPIJA.db`):
   `railway ssh -- "cd /data && cp backups/KOPIJA.db restore.db && mv mossbloom.db broken.db && rm -f mossbloom.db-wal mossbloom.db-shm && mv restore.db mossbloom.db"`
3. Iškart paleisti servisą iš naujo (`railway restart`).
4. Patikrinti prisijungimą, užsakymų ir klientų skaičių.

## Atšaukti blogą atnaujinimą
Railway → Deployments → ankstesnis sėkmingas diegimas → **Redeploy**. Duomenų tai nepakeičia.

## Pamirštas savininko slaptažodis
`railway ssh -- "cd /app && node scripts/reset-password.js admin"`
Parodomas naujas laikinas slaptažodis, paskyra įjungiama ir tampa savininko. Prisijungus jį iškart pakeiskite.
