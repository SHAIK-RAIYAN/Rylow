/**
 * Double Metaphone (Lawrence Philips), written for short English and technical words.
 * Returns [primary, secondary]; the secondary equals the primary when there is no
 * alternate. Keys are capped at 8 characters. Non-letters are ignored.
 */
export function doubleMetaphone(input: string): [string, string] {
  const word = input.toUpperCase().replace(/[^A-Z]/g, "");
  const len = word.length;
  if (len === 0) return ["", ""];
  let pri = "";
  let sec = "";
  const add = (p: string, s: string = p) => {
    pri += p;
    sec += s;
  };
  const at = (i: number) => (i >= 0 && i < len ? word.charAt(i) : "");
  const sub = (i: number, n: number) => (i >= 0 ? word.substr(i, n) : "");
  const isVowel = (i: number) => "AEIOUY".includes(at(i)) && at(i) !== "";
  const slavoGermanic = /W|K|CZ|WITZ/.test(word);
  const oneOf = (s: string, ...list: string[]) => list.includes(s);

  let i = 0;
  if (oneOf(sub(0, 2), "GN", "KN", "PN", "WR", "PS")) i = 1;
  if (at(0) === "X") {
    add("S");
    i = 1;
  }

  while (i < len && (pri.length < 8 || sec.length < 8)) {
    const c = at(i);
    switch (c) {
      case "A":
      case "E":
      case "I":
      case "O":
      case "U":
      case "Y":
        if (i === 0) add("A");
        i++;
        break;
      case "B":
        add("P");
        i += at(i + 1) === "B" ? 2 : 1;
        break;
      case "C":
        if (
          i > 1 &&
          !isVowel(i - 2) &&
          sub(i - 1, 3) === "ACH" &&
          at(i + 2) !== "I" &&
          (at(i + 2) !== "E" || oneOf(sub(i - 2, 6), "BACHER", "MACHER"))
        ) {
          add("K");
          i += 2;
        } else if (i === 0 && sub(i, 6) === "CAESAR") {
          add("S");
          i += 2;
        } else if (sub(i, 4) === "CHIA") {
          add("K");
          i += 2;
        } else if (sub(i, 2) === "CH") {
          if (i > 0 && sub(i, 4) === "CHAE") add("K", "X");
          else if (
            i === 0 &&
            (oneOf(sub(i + 1, 5), "HARAC", "HARIS") ||
              oneOf(sub(i + 1, 3), "HOR", "HYM", "HIA", "HEM")) &&
            sub(0, 5) !== "CHORE"
          )
            add("K");
          else if (
            oneOf(sub(0, 4), "VAN ", "VON ") ||
            sub(0, 3) === "SCH" ||
            oneOf(sub(i - 2, 6), "ORCHES", "ARCHIT", "ORCHID") ||
            oneOf(at(i + 2), "T", "S") ||
            ((oneOf(at(i - 1), "A", "O", "U", "E") || i === 0) &&
              oneOf(at(i + 2), "L", "R", "N", "M", "B", "H", "F", "V", "W"))
          )
            add("K");
          else if (i > 0) add(sub(0, 2) === "MC" ? "K" : "X", "K");
          else add("X");
          i += 2;
        } else if (sub(i, 2) === "CZ" && sub(i - 2, 4) !== "WICZ") {
          add("S", "X");
          i += 2;
        } else if (sub(i + 1, 3) === "CIA") {
          add("X");
          i += 3;
        } else if (sub(i, 2) === "CC" && !(i === 1 && at(0) === "M")) {
          if (oneOf(at(i + 2), "I", "E", "H") && sub(i + 2, 2) !== "HU") {
            if ((i === 1 && at(i - 1) === "A") || oneOf(sub(i - 1, 5), "UCCEE", "UCCES")) add("KS");
            else add("X");
            i += 3;
          } else {
            add("K");
            i += 2;
          }
        } else if (oneOf(sub(i, 2), "CK", "CG", "CQ")) {
          add("K");
          i += 2;
        } else if (oneOf(sub(i, 2), "CI", "CE", "CY")) {
          if (oneOf(sub(i, 3), "CIO", "CIE", "CIA")) add("S", "X");
          else add("S");
          i += 2;
        } else {
          add("K");
          if (oneOf(sub(i + 1, 2), " C", " Q", " G")) i += 3;
          else if (oneOf(at(i + 1), "C", "K", "Q") && !oneOf(sub(i + 1, 2), "CE", "CI")) i += 2;
          else i += 1;
        }
        break;
      case "D":
        if (sub(i, 2) === "DG") {
          if (oneOf(at(i + 2), "I", "E", "Y")) {
            add("J");
            i += 3;
          } else {
            add("TK");
            i += 2;
          }
        } else if (oneOf(sub(i, 2), "DT", "DD")) {
          add("T");
          i += 2;
        } else {
          add("T");
          i++;
        }
        break;
      case "F":
        add("F");
        i += at(i + 1) === "F" ? 2 : 1;
        break;
      case "G":
        if (at(i + 1) === "H") {
          if (i > 0 && !isVowel(i - 1)) {
            add("K");
            i += 2;
          } else if (i === 0) {
            if (at(i + 2) === "I") add("J");
            else add("K");
            i += 2;
          } else if (
            (i > 1 && oneOf(at(i - 2), "B", "H", "D")) ||
            (i > 2 && oneOf(at(i - 3), "B", "H", "D")) ||
            (i > 3 && oneOf(at(i - 4), "B", "H"))
          ) {
            i += 2;
          } else {
            if (i > 2 && at(i - 1) === "U" && oneOf(at(i - 3), "C", "G", "L", "R", "T")) add("F");
            else if (i > 0 && at(i - 1) !== "I") add("K");
            i += 2;
          }
        } else if (at(i + 1) === "N") {
          if (i === 1 && isVowel(0) && !slavoGermanic) add("KN", "N");
          else if (sub(i + 2, 2) !== "EY" && at(i + 1) !== "Y" && !slavoGermanic) add("N", "KN");
          else add("KN");
          i += 2;
        } else if (sub(i + 1, 2) === "LI" && !slavoGermanic) {
          add("KL", "L");
          i += 2;
        } else if (
          i === 0 &&
          (at(i + 1) === "Y" ||
            oneOf(sub(i + 1, 2), "ES", "EP", "EB", "EL", "EY", "IB", "IL", "IN", "IE", "EI", "ER"))
        ) {
          add("K", "J");
          i += 2;
        } else if (
          (sub(i + 1, 2) === "ER" || at(i + 1) === "Y") &&
          !oneOf(sub(0, 6), "DANGER", "RANGER", "MANGER") &&
          !oneOf(at(i - 1), "E", "I") &&
          !oneOf(sub(i - 1, 3), "RGY", "OGY")
        ) {
          add("K", "J");
          i += 2;
        } else if (oneOf(at(i + 1), "E", "I", "Y") || oneOf(sub(i - 1, 4), "AGGI", "OGGI")) {
          if (oneOf(sub(0, 4), "VAN ", "VON ") || sub(0, 3) === "SCH" || sub(i + 1, 2) === "ET")
            add("K");
          else if (sub(i + 1, 4) === "IER ") add("J");
          else add("J", "K");
          i += 2;
        } else {
          add("K");
          i += at(i + 1) === "G" ? 2 : 1;
        }
        break;
      case "H":
        if ((i === 0 || isVowel(i - 1)) && isVowel(i + 1)) {
          add("H");
          i += 2;
        } else i++;
        break;
      case "J":
        if (sub(i, 4) === "JOSE" || sub(0, 4) === "SAN ") {
          if ((i === 0 && at(i + 4) === " ") || sub(0, 4) === "SAN ") add("H");
          else add("J", "H");
          i++;
        } else {
          if (i === 0 && sub(i, 4) !== "JOSE") add("J", "A");
          else if (isVowel(i - 1) && !slavoGermanic && oneOf(at(i + 1), "A", "O")) add("J", "H");
          else if (i === len - 1) add("J", "");
          else if (
            !oneOf(at(i + 1), "L", "T", "K", "S", "N", "M", "B", "Z") &&
            !oneOf(at(i - 1), "S", "K", "L")
          )
            add("J");
          i += at(i + 1) === "J" ? 2 : 1;
        }
        break;
      case "K":
        add("K");
        i += at(i + 1) === "K" ? 2 : 1;
        break;
      case "L":
        if (at(i + 1) === "L") {
          if (
            (i === len - 3 && oneOf(sub(i - 1, 4), "ILLO", "ILLA", "ALLE")) ||
            ((oneOf(sub(len - 2, 2), "AS", "OS") || oneOf(at(len - 1), "A", "O")) &&
              sub(i - 1, 4) === "ALLE")
          ) {
            add("L", "");
          } else add("L");
          i += 2;
        } else {
          add("L");
          i++;
        }
        break;
      case "M":
        add("M");
        if (
          (sub(i - 1, 3) === "UMB" && (i + 1 === len - 1 || sub(i + 2, 2) === "ER")) ||
          at(i + 1) === "M"
        )
          i += 2;
        else i++;
        break;
      case "N":
        add("N");
        i += at(i + 1) === "N" ? 2 : 1;
        break;
      case "P":
        if (at(i + 1) === "H") {
          add("F");
          i += 2;
        } else {
          add("P");
          i += oneOf(at(i + 1), "P", "B") ? 2 : 1;
        }
        break;
      case "Q":
        add("K");
        i += at(i + 1) === "Q" ? 2 : 1;
        break;
      case "R":
        if (
          i === len - 1 &&
          !slavoGermanic &&
          sub(i - 2, 2) === "IE" &&
          !oneOf(sub(i - 4, 2), "ME", "MA")
        )
          add("", "R");
        else add("R");
        i += at(i + 1) === "R" ? 2 : 1;
        break;
      case "S":
        if (oneOf(sub(i - 1, 3), "ISL", "YSL")) i++;
        else if (i === 0 && sub(i, 5) === "SUGAR") {
          add("X", "S");
          i++;
        } else if (sub(i, 2) === "SH") {
          if (oneOf(sub(i + 1, 4), "HEIM", "HOEK", "HOLM", "HOLZ")) add("S");
          else add("X");
          i += 2;
        } else if (oneOf(sub(i, 3), "SIO", "SIA") || sub(i, 4) === "SIAN") {
          if (!slavoGermanic) add("S", "X");
          else add("S");
          i += 3;
        } else if ((i === 0 && oneOf(at(i + 1), "M", "N", "L", "W")) || at(i + 1) === "Z") {
          add("S", "X");
          i += at(i + 1) === "Z" ? 2 : 1;
        } else if (sub(i, 2) === "SC") {
          if (at(i + 2) === "H") {
            if (oneOf(sub(i + 3, 2), "OO", "ER", "EN", "UY", "ED", "EM")) {
              if (oneOf(sub(i + 3, 2), "ER", "EN")) add("X", "SK");
              else add("SK");
            } else if (i === 0 && !isVowel(3) && at(3) !== "W") add("X", "S");
            else add("X");
          } else if (oneOf(at(i + 2), "I", "E", "Y")) add("S");
          else add("SK");
          i += 3;
        } else {
          if (i === len - 1 && oneOf(sub(i - 2, 2), "AI", "OI")) add("", "S");
          else add("S");
          i += oneOf(at(i + 1), "S", "Z") ? 2 : 1;
        }
        break;
      case "T":
        if (sub(i, 4) === "TION") {
          add("X");
          i += 3;
        } else if (oneOf(sub(i, 3), "TIA", "TCH")) {
          add("X");
          i += 3;
        } else if (sub(i, 2) === "TH" || sub(i, 3) === "TTH") {
          if (
            oneOf(sub(i + 2, 2), "OM", "AM") ||
            oneOf(sub(0, 4), "VAN ", "VON ") ||
            sub(0, 3) === "SCH"
          )
            add("T");
          else add("0", "T");
          i += 2;
        } else {
          add("T");
          i += oneOf(at(i + 1), "T", "D") ? 2 : 1;
        }
        break;
      case "V":
        add("F");
        i += at(i + 1) === "V" ? 2 : 1;
        break;
      case "W":
        if (sub(i, 2) === "WR") {
          add("R");
          i += 2;
        } else {
          if (i === 0 && (isVowel(i + 1) || sub(i, 2) === "WH")) {
            if (isVowel(i + 1)) add("A", "F");
            else add("A");
          }
          if (
            (i === len - 1 && isVowel(i - 1)) ||
            oneOf(sub(i - 1, 5), "EWSKI", "EWSKY", "OWSKI", "OWSKY") ||
            sub(0, 3) === "SCH"
          )
            add("", "F");
          else if (oneOf(sub(i, 4), "WICZ", "WITZ")) add("TS", "FX");
          i++;
        }
        break;
      case "X":
        if (
          !(
            i === len - 1 &&
            (oneOf(sub(i - 3, 3), "IAU", "EAU") || oneOf(sub(i - 2, 2), "AU", "OU"))
          )
        )
          add("KS");
        i += oneOf(at(i + 1), "C", "X") ? 2 : 1;
        break;
      case "Z":
        if (at(i + 1) === "H") {
          add("J");
          i += 2;
        } else {
          if (
            oneOf(sub(i + 1, 2), "ZO", "ZI", "ZA") ||
            (slavoGermanic && i > 0 && at(i - 1) !== "T")
          )
            add("S", "TS");
          else add("S");
          i += at(i + 1) === "Z" ? 2 : 1;
        }
        break;
      default:
        i++;
    }
  }
  return [pri.slice(0, 8), sec.slice(0, 8)];
}
