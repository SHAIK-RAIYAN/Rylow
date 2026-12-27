/**
 * Everyday English words. The corrector never "fixes" a plain word into a vocabulary
 * term and never re-cases a term that is itself a plain word (Go, Swift, Linear, Express).
 * Too many boosted common words is a known cause of over-correction.
 */
const WORDS = `
a about above across act add after again against all almost along already also although always am among an and
another any anyone anything are around as ask at away back bad base be because become been before began begin
behind being below best better between big bit both bring build but by call came can cannot case change check
close code come could create current cut data day did do does done down during each early else end enough even
ever every example fail fall far fast few file find fine first fix for form found from full get give go going
gone good got great group had has have he help her here high him his hold how however i if in include into is
it its job just keep kind know large last late later least left less let life like line list little long look
lot low made make many may me mean might more most move much must my name need never new next no not note now
number of off often old on once one only open or other our out over own part pass past people place plan play
point put read real right run said same saw say see seem set several shall she should show side since small so
some something soon start state still stop such sure take tell test than that the their them then there these
they thing think this those though three through time to too took top try turn two under until up upon us use
used using very want was way we well went were what when where whether which while who whole why will with
within without word work would write year yes yet you your
about actually add added adding address after again agent already also always another answer any app apply
approve are around ask asked available because before below best between block both branch break call called
can change changes check class clean clear client close come command commit common compare complete config
connect contain content context continue control copy correct could count create current custom data debug
default define delete deploy describe design detail develop different directory display do document done
down each edit else empty enable end error even event every exact exist expect explain export extra fail
failed false feature field file filter final find finish first fix flag flow follow format found function
future general generate get give global good handle has have header help hide history hook how idea ignore
import improve info input install instead interface issue item keep key know language last later layer
learn least length level library limit link load local lock log look loop main make manage map match
maybe memory merge message method might mode model module more move name need network never new next node
none normal note number object only open option order other output over package page parent parse part
path pattern plain plan point policy port possible post prefer prepare present previous print private
problem process program project provide public pull push query question quick quiet random range rate
read ready real reason record reduce refer remove rename repeat replace report request require reset
resolve response rest result return review right role root route rule run safe same save scope screen
script search second section see select send server service session set setting setup share short should
show simple single size skip small some source space speed split stack standard start state status step
store stream string style submit success support switch system table take target task test text then
there thing think this time token tool top track tree true try type under update upload use user value
variable version view wait want warning watch web when where while whole window with without work
would wrong
linear express helm poetry cargo sentry whisper transformers phoenix lambda swift ruby rails rust lua perl
go dart zig unity spring rag yarn caddy kafka remix solid cohere together fireworks gemini azure
`;

export const COMMON_WORDS: ReadonlySet<string> = new Set(WORDS.split(/\s+/).filter(Boolean));

/** Terms that are ordinary words: matched only when written exactly or through an alias. */
export function isCommonWord(w: string): boolean {
  return COMMON_WORDS.has(w.toLowerCase());
}
