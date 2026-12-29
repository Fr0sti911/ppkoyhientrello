# PP Köyhien työtaulu

Suomenkielinen työtaulu ja tapahtumaloki. Node.js, Express ja PostgreSQL.

## Railway

1. Luo Railway-projektiin GitHub-repositoriosta palvelu.
2. Lisää PostgreSQL-palvelu samaan projektiin.
3. Lisää sovelluspalvelun muuttujat:
   - `DATABASE_URL` (viittaus PostgreSQL-palvelun DATABASE_URL-muuttujaan).
   - `ADMIN_USERNAME`: ensimmäisen ylläpitäjän käyttäjätunnus (oletus `fr0sti`).
   - `ADMIN_PASSWORD`: vähintään 12 merkkiä pitkä vahva salasana; tarvitaan vain ensimmäisen ylläpitäjän luomiseen.
4. Generoi julkinen domain Railwayn palvelun Networking-osiosta.
5. Kirjaudu ja lisää muut käyttäjät Käyttäjät-välilehdeltä.

Tietokantataulut luodaan käynnistyksessä. Ei kirjautumistunnuksia repositoriossa. Kirjautumissalasanat hajautetaan scrypt-algoritmilla ja istunnot tallennetaan tietokantaan. Poista ADMIN_PASSWORD ympäristömuuttujista ensimmäisen onnistuneen kirjautumisen jälkeen.

## Käytöt

- Tehtävät: lisää, muokkaa, siirrä vaiheesta toiseen, kommentoi ja arkistoi.
- Bugit: erillinen bugitaulu, jossa ilmoitukset, korjaus ja testaus.
- Aikataulu: määräajan mukaan järjestetty tehtävä- ja bugilista.
- Päivitysloki: käsin kirjattavat palvelinpäivitykset, päivämäärä, kohde, kuvaus ja versio.
- Tapahtumaloki: automaattiset muutokset ja käsin lisättävät kirjaukset.
- Käyttäjät: ylläpitäjä luo tiimin tunnukset sekä hallitsee käyttöoikeuksia.


## Discord-kirjautuminen ja hyväksyntä

1. Luo sovellus Discord Developer Portalissa (https://discord.com/developers/applications).
2. Lisää OAuth2 Redirects -kohtaan `https://ppkoyhientrello-production.up.railway.app/auth/discord/callback`.
3. Lisää Railwayn sovelluspalveluun `DISCORD_CLIENT_ID` ja `DISCORD_CLIENT_SECRET` (salaisuus vain ympäristömuuttujaksi, ei GitHubiin). Jos käytät muuta domainia, aseta myös `DISCORD_REDIRECT_URI` täsmälleen OAuth2-portaalin vastaavaksi.
4. Kirjaudu ylläpitäjän varakirjautumisella, avaa oma käyttäjätunnuksesi ja yhdistä Discord. Säilytä ylläpitäjän varasalasana.
5. Jaa sivun osoite. Uudet käyttäjät kirjautuvat Discordilla, ja ylläpitäjä hyväksyy heidät Käyttäjät-välilehdeltä. Hyväksynnässä voi luoda uuden jäsenen tai yhdistää aiempaan jäsentunnukseen.

Vain Discordin identify-oikeus tarvitaan. Roolia, bottia tai Discord-palvelimen jäsenyyttä ei vaadita. Käyttöpyyntö ei anna pääsyä työtauluun. Kun Discord on määritetty, jäsenten salasanakirjautuminen poistuu käytöstä, mutta ylläpitäjän varakirjautuminen jää.

## Ticketbotin automaattiset bugiraportit

Aseta Railwayn työtaulupalveluun vähintään 32-merkkinen satunnainen `BUG_REPORT_API_KEY`. Pidä avain salassa. Ticketbotin UpCloud-palvelimen .env-tiedostoon asetetaan sama avain, `BUG_REPORT_API_URL=https://ppkoyhientrello-production.up.railway.app/api/integrations/discord/bugs` sekä `BUG_REPORT_CATEGORY_ID`.

Automaattisesti tuodut raportit näkyvät Bugit → Ilmoitettu -sarakkeessa. Tuodaan vain alkuperäisen lomakkeen vastaukset, ilmoittajan Discord-nimi, ilmoitusaika ja alkuperäisen ticket-viestin linkki; ei koko keskustelua tai myöhempiä liitteitä. Sama Discord-kanava voi luoda vain yhden raportin. API ei anna pääsyä työtaulun sisältöön.

Ylläpitäjä voi poistaa tehtävän tai bugin pysyvästi sen tietojen valintaikkunasta. Kommentit poistetaan samalla, tapahtumaloki säilyy. Arkistointi säilyy palautettavana vaihtoehtona. Poistettu Discordista tuotu bugi ei ilmesty uudelleen saman ticketin uudelleenlähetyksestä.

## Työtaulun ilmoitukset Discordiin (Valvomo)

Luo Valvomoon yksityinen ylläpidon tekstikanava ja sen asetuksista webhook. Kopioi webhookin koko HTTPS-osoite Railwayn työtaulupalvelun salaiseksi muuttujaksi `DISCORD_ACTIVITY_WEBHOOK_URL`. Ei GitHubiin eikä chattiin. Ota uusi muuttuja käyttöön (Deploy).

Webhook lähettää ainoastaan tavallisten tehtävien luonti-, muokkaus-, arkistointi-, palautus- ja poistoilmoitukset. Bugit eivät aiheuta työtaulusta lähteviä Discord-ilmoituksia. Discordista työtauluun tulevien bugiraporttien siirto säilyy ennallaan. Mukana on otsikko, tekijä, tila ja vastuuhenkilö, mutta ei kuvauksia tai kommenttien sisältöjä. Uuden osoituksen ja tilamuutoksen yhteydessä aktiivinen vastuuhenkilö tägätään käyttäen työtauluun yhdistetyn Discord-tunnuksen ID:tä. Jos tunnusta ei ole yhdistetty, ilmoituksessa näkyy nimi ilman pingistä. Kanavassa tulee käyttää samoja tai tiukempia näkyvyysrajoituksia kuin työtaululla. Uudet ilmoitukset jonotetaan tietokantaan ja lähetys yritetään uudelleen Discordin virheissä. Ennen webhookin asettamista tehtyjä tapahtumia ei lähetetä takautuvasti.
