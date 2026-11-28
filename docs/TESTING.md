# Linux Savanna Browser 0.1.2: lista testów i plan

Paczka: `~/Pobrane/apki_claude/linux-savanna-browser/linux-savanna-browser_0.1.2_amd64.deb`

Legenda: ✅ sprawdzone w moim izolowanym teście, 🔲 do sprawdzenia tylko na Twoim pulpicie.

## 1. Co powinno działać i jak to sprawdzić

### Okno i karty
| Co | Jak sprawdzić | Stan |
|---|---|---|
| Zamykanie kart | ×, środkowy przycisk myszy, Ctrl+W | ✅ × w teście, 🔲 reszta |
| Nowa karta, przywracanie | Ctrl+T, przycisk +, Ctrl+Shift+T | 🔲 |
| Przełączanie kart | Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+1…9 | 🔲 |
| Przeciąganie kart | złap kartę i przesuń w lewo/prawo | 🔲 |
| Menu karty | prawy przycisk na karcie: duplikuj, wycisz, zamknij | 🔲 |
| Przesuwanie okna | złap pusty pasek kart | 🔲 |
| Maksymalizacja, minimalizacja, zamknięcie | przyciski w prawym górnym rogu, dwuklik w pasek kart | 🔲 |
| Zmiana rozmiaru | przeciągnij krawędź okna | 🔲 |
| Pełny ekran | F11; film na pełnym ekranie (YouTube) chowa paski | 🔲 |
| Przywracanie sesji | zamknij z kilkoma kartami i uruchom ponownie | 🔲 |
| Ikona jasna/ciemna w docku | zmień motyw w Ustawieniach systemu | 🔲 |

### Pasek adresu
| Co | Jak sprawdzić | Stan |
|---|---|---|
| Wyszukiwanie i adresy | wpisz tekst albo `wikipedia.org`; Alt+Enter otwiera w nowej karcie | 🔲 |
| Podpowiedzi | podczas pisania pojawiają się zakładki i historia; strzałki ↑/↓ | 🔲 |
| Skróty | Ctrl+L, F6, Alt+D | ✅ fokus |
| Kłódka i ostrzeżenie | kłódka przy HTTPS, trójkąt przy HTTP | ✅ |
| Gwiazdka | Ctrl+D albo ☆ dodaje do paska zakładek, drugie kliknięcie usuwa | 🔲 |
| Wyszukiwanie na stronie | Ctrl+F, Enter / Shift+Enter, Esc | 🔲 |
| Powiększenie | Ctrl+= / Ctrl+- / Ctrl+0, Ctrl + kółko myszy | 🔲 |

### Prywatność i bezpieczeństwo
| Co | Jak sprawdzić | Stan |
|---|---|---|
| Tarcza (reklamy i trackery) | duża strona z wiadomościami → liczba przy tarczy → kliknij tarczę | ✅ 4/4 trackery |
| Wyłączenie tarczy dla strony | przełącznik „Chroń tę stronę” odświeża stronę bez blokowania | 🔲 |
| Test zewnętrzny | https://d3ward.github.io/toolz/adblock i https://coveryourtracks.eff.org | 🔲 |
| Tryb tylko HTTPS | wpisz `http://neverssl.com` → ostrzeżenie → „Przejdź…” | ✅ |
| Parametry śledzące | link z `?utm_source=…&fbclid=…` otwiera się bez nich | ✅ |
| Okno prywatne | Ctrl+Shift+N: fioletowy pasek; po zamknięciu nic nie zostaje w historii | 🔲 |
| Uprawnienia | kamera albo lokalizacja (np. Google Maps, „Moja lokalizacja”) pyta: Zezwól / Zablokuj | 🔲 |
| Linki do aplikacji | link `mailto:` pyta przed otwarciem programu pocztowego | 🔲 |

### DRM (Widevine)
| Co | Jak sprawdzić | Stan |
|---|---|---|
| Moduł gotowy | Ustawienia → Treści chronione: „Widevine działa” | ✅ |
| Odtwarzanie | Spotify Web, Netflix, Apple Music w przeglądarce, Disney+ | 🔲 |

Na Linuksie Widevine działa w trybie L3, tak samo jak Chrome, więc Netflix gra w około 720p.

### Zakładki
| Co | Jak sprawdzić | Stan |
|---|---|---|
| Import z Brave i Firefoksa | Menu ⋯ → Zakładki → Importuj zakładki | 🔲 (wykryte: Brave „Osobiste”, Firefox) |
| Import z Safari | Mac: Plik → Eksportuj → Zakładki…; iPhone: Ustawienia → Aplikacje → Safari → Eksportuj; potem „Wybierz plik…” | ✅ na pliku testowym |
| Duplikaty | drugi import tych samych zakładek pomija powtórki | ✅ |
| Menedżer | Ctrl+Shift+O: foldery, edycja, usuwanie, przeciąganie, wyszukiwanie | 🔲 |
| Pasek zakładek | Ctrl+Shift+B; foldery rozwijają menu | 🔲 |
| Eksport | menedżer → „Eksportuj zakładki do HTML…” | 🔲 |
| Nowa karta | Ulubione, często odwiedzane, raport prywatności | ✅ |

### Inne
| Co | Jak sprawdzić | Stan |
|---|---|---|
| Pobieranie | pobierz plik: ikona z postępem, powiadomienie, plik w `~/Pobrane` | 🔲 |
| „Zapisz jako…” | prawy przycisk na linku albo obrazku | 🔲 |
| Menu kontekstowe | link w nowej karcie, kopiuj, szukaj zaznaczonego tekstu, zbadaj | 🔲 |
| Ustawienia | wyszukiwarka, język, bezpieczny DNS, czyszczenie danych | ✅ wygląd |
| Menu w stylu Aurora | ⋯, prawy przycisk na stronie i na karcie, foldery na pasku zakładek; strzałki, Enter, Esc | ✅ |
| Aktualizacje | Ustawienia → Aktualizacje → „Sprawdź teraz”; przy nowej wersji kropka na ⋯ i „Zainstaluj i uruchom ponownie” (system zapyta o hasło) | ✅ wykrywanie, 🔲 instalacja |
| Domyślna przeglądarka | Ustawienia systemu → Aplikacje → Domyślne → Savanna | 🔲 |

## 2. Znane ograniczenia 0.1.x
- Logowanie do Google może czasem pokazać „ta przeglądarka może nie być bezpieczna”, jak w innych przeglądarkach na Electronie.
- Ochrona przed fingerprintingiem jest słabsza niż w Brave: skrypt w stronie, a nie zmiany w silniku.
- Brak Safe Browsing (ostrzeżeń przed stronami z malware/phishingiem).
- Brak rozszerzeń Chrome i synchronizacji.
- Historia nie ma jeszcze własnej strony; działa tylko w podpowiedziach i „Często odwiedzane”.
- Electron dostaje poprawki bezpieczeństwa kilka dni do kilku tygodni po Chrome, więc trzeba wydawać nowe wersje regularnie.
- Brak synchronizacji z iCloud (powody w `FEASIBILITY.md`).

## 3. Plan na kolejne wersje

Aktualny plan jest w [ROADMAP.md](ROADMAP.md) (wygląd Safari, hasła, iPhone).
