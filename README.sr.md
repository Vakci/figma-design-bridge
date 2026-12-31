# Design Bridge

[English](README.md)

Design Bridge omogućava tvom coding agentu (Claude Code, Codex ili bilo koji drugi koji ume da pokreće komande) da dizajnira u Figma fajlu koji ti je otvoren. Ti kažeš šta želiš, a on pravi prave Figma slojeve, komponente, Auto Layout, stilove i varijable, pa sve i dalje možeš da doteruješ ručno.

Ne treba ti Figma API token ni plaćen Figma nalog, a sa računara ne odlazi ništa osim onoga što agent šalje svom modelu.

## Šta ti treba

- Figma desktop aplikacija i besplatan Figma nalog. Lokalni plugin ne može da se učita u browseru.
- [Node.js](https://nodejs.org) 22 ili noviji i Git.
- Coding agent koji može da pokreće komande u terminalu.

Uz pravu Figmu je do sada korišćen samo na Windowsu.

## Početak

**1. Instaliraj ga, jednom.** Zamoli agenta da u tvom korisničkom folderu pokrene ove komande, ili ih pokreni sam:

```sh
git clone https://github.com/Vakci/figma-design-bridge.git
cd figma-design-bridge
npm link
design-bridge install-skill --claude
```

Za Codex poslednji red promeni u `design-bridge install-skill --codex`. Folder ostavi tu gde jeste: Figma iz njega učitava plugin.
Druga mogućnost: samo uputi svog agenta na ovaj repo i zamoli ga da ga instalira.

**2. Pokreni ga.** Otvori nov razgovor sa agentom i reci: **Pokreni Design Bridge.**

**3. Otvori plugin u Figmi.** Prvi put ga uvezi: u Figma desktop aplikaciji otvori dizajn fajl, izaberi **Plugins → Development → Import plugin from manifest…** i u folderu iz prvog koraka izaberi `manifest.json`. Zatim pokreni **Plugins → Development → Design Bridge**. Na dnu platna pojavi se mali prozor **Design Bridge**. U panel se otvori samo kad nešto traži tvoju pažnju.

**4. Traži šta ti treba.** Na primer:

> Koristi Design Bridge. Dizajniraj karticu cenovnika sa tri paketa u novom frejmu.

> Koristi Design Bridge. Napravi paletu boja iz logo.png u svih šest harmonija, kao jednu komponentu koju mogu da prebacujem.

> Koristi Design Bridge. Spakuj izabrani frejm za predaju u kod.

Sledeći put kreni od drugog koraka. Uvoz iz trećeg koraka radiš samo jednom.

## Dobro je znati

- Svaku izmenu možeš da vratiš sa Undo u Figmi.
- Plugin zaustavljaš zatvaranjem malog prozora **Design Bridge**, ili zatvaranjem fajla. Servis se zatim sam ugasi posle tri minuta, pa ništa ne ostaje da radi.
- Agent zna kako Figma radi, ali ne i tvoj ukus. Daj mu smernice za dizajn svog projekta, ili skill za tipografiju, boje i raspored, i on će ih primeniti.

## Više

Ove strane su na engleskom:

- [Nešto ne radi](docs/troubleshooting.md)
- [Reference](docs/reference.md): komande za terminal, sve operacije, ograničenja i bezbednost
- [Izmene po verzijama](CHANGELOG.md)

## Licenca

MIT. Vidi [LICENSE](LICENSE).
