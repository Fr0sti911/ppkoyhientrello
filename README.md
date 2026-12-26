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

