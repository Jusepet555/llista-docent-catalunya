# Llista Docent Catalunya

**Versió:** v5.11 · designed by Jusepetdepona

Llista Docent Catalunya és una eina web orientativa pensada per ajudar docents a ordenar centres, municipis i comarques de Catalunya segons la proximitat des d’un punt d’origen indicat amb coordenades.

L’aplicació està pensada per funcionar com una web estàtica: es pot obrir en local amb `index.html` o publicar fàcilment amb GitHub Pages.

---

## Avís important

Aquesta eina **és orientativa**.

Les dades poden contenir errors, canvis posteriors, interpretacions revisables o diferències respecte a altres serveis de mapes. Abans de prendre decisions importants, cal comprovar sempre la informació amb:

- les fonts oficials del Departament d’Educació;
- el directori oficial de centres;
- les convocatòries o resolucions vigents;
- un servei de rutes actualitzat, com Google Maps o similar.

Els temps de trajecte poden variar segons trànsit, carretera, criteris del motor de rutes, talls, obres o actualitzacions de mapes.

---

## Què permet fer?

L’eina permet:

- crear una llista d’escoles públiques ordenades per proximitat;
- crear una llista de municipis amb escola pública;
- veure els centres que hi ha dins de cada municipi;
- consultar una llista complementària de comarques;
- aplicar filtres sobre tipus de centre;
- detectar centres rurals o vinculats a ZER;
- marcar centres de màxima complexitat segons la taula precarregada;
- calcular distàncies i temps aproximats;
- recalcular rutes reals amb OpenRouteService, si s’introdueix una clau API;
- obrir cada trajecte a Google Maps per contrastar-lo manualment;
- copiar resultats;
- exportar resultats en CSV.

---

## Com s’utilitza?

### 1. Posar les coordenades de casa

L’origen de la cerca són les coordenades exactes de casa o del punt de sortida.

Format recomanat:

```text
40.81612, 0.40542
```

Es poden copiar des de Google Maps.

A l’app hi ha un botó per obrir Google Maps i facilitar aquesta operació.

---

### 2. Triar el tipus de llista

L’aplicació permet triar entre:

```text
Escoles públiques
Municipis amb escola pública
```

La vista d’escoles mostra centres concrets.

La vista de municipis agrupa els centres per municipi. Quan es desplega un municipi, es poden veure els centres que hi ha dins, amb la mateixa disposició de dades i amb botó per obrir la ruta.

---

### 3. Aplicar filtres

Els filtres principals són:

- totes les escoles públiques;
- només ordinàries;
- només rurals / ZER detectades;
- només centres amb ZER detectada;
- només màxima complexitat;
- excloure màxima complexitat;
- incloure o no Institut Escola;
- mode estricte Infantil + Primària.

El mode estricte només mostra centres on l’aplicació detecta clarament ensenyaments d’Infantil i Primària.

---

### 4. Ordenar per temps o distància

La llista es pot ordenar per:

```text
Temps en cotxe
Distància
```

Sense OpenRouteService, el temps és una estimació aproximada.

Amb OpenRouteService activat, es recalculen rutes reals per als candidats més propers.

---

## Rutes reals amb OpenRouteService

L’aplicació pot utilitzar OpenRouteService per calcular temps i distàncies de trajecte més realistes.

Per fer-ho cal:

1. aconseguir una clau API d’OpenRouteService;
2. enganxar-la a l’apartat “Rutes reals”;
3. activar l’opció de calcular rutes reals;
4. prémer “Crea la llista”.

L’app inclou un botó:

```text
Aconseguir clau ORS
```

Aquest botó obre la pàgina d’OpenRouteService per iniciar sessió o crear un compte.

La clau API es pot desar al navegador. No s’envia a cap servidor propi d’aquesta app; només s’utilitza des del navegador per fer peticions a OpenRouteService.

---

## Google Maps

L’eina no utilitza l’API de Google Maps.

El botó:

```text
Obrir ruta
```

només obre una pestanya de Google Maps amb l’origen i la destinació preparats.

Això serveix per comparar manualment el resultat amb OpenRouteService o amb altres criteris de ruta.

---

## Dades precarregades

L’app inclou dades precarregades per facilitar-ne l’ús sense haver de carregar fitxers manualment.

Inclou:

- centres educatius;
- informació de ZER;
- centres de màxima complexitat;
- comarques.

Tot i això, aquestes dades poden quedar desactualitzades. Per això és important verificar sempre els casos importants amb fonts oficials.

---

## Fitxers del projecte

El projecte està format per aquests fitxers principals:

```text
index.html
style.css
core.js
ui-enhancements.js
comarques.js
preloaded-data.js
README.md
README.txt
```

### `index.html`

Conté l’estructura de la pàgina web.

### `style.css`

Conté el disseny visual.

### `core.js`

Conté el nucli funcional de l’app: càrrega de dades, filtres, càlculs, rutes, exportació i accions principals.

### `ui-enhancements.js`

Conté millores visuals i comportaments afegits, com la vista de municipis, desplegables, botons de Google Maps i refinaments d’interfície.

### `comarques.js`

Conté dades de comarques i capitals de comarca.

### `preloaded-data.js`

Conté les dades precarregades perquè l’app pugui funcionar sense carregar fitxers externs.

---

## Publicació a GitHub Pages

Per publicar l’eina:

1. crea un repositori nou a GitHub;
2. puja tots els fitxers de la carpeta;
3. entra a **Settings > Pages**;
4. selecciona la branca principal, normalment `main`;
5. tria la carpeta arrel `/root`;
6. desa els canvis;
7. espera que GitHub generi l’enllaç públic.

L’enllaç tindrà un format semblant a:

```text
https://usuari.github.io/nom-del-repositori/
```

---

## Recomanació d’ús

Aquesta eina pot ser molt útil per fer una primera ordenació o planificació, però no hauria de ser l’única font per decidir.

Abans de confirmar una llista o prendre una decisió, és recomanable revisar:

- el centre concret;
- el municipi;
- els ensenyaments impartits;
- si és ZER o no;
- si és de màxima complexitat;
- el temps real de trajecte;
- la normativa i dades oficials vigents.

---

## Crèdits

**Llista Docent Catalunya**  
v5.11 · designed by Jusepetdepona
