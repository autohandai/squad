// The composed cast (ADR-0243): real birds from around the world, each one a
// line that bird-composer.js turns into a face. Recognisable from colour and
// one to three marks, like the hand-drawn 26 in bird-faces.js.
//
//   id | Label[/also known as] | shape body | beak colour [extra] | mark colour | …
//
// `id` is lowercase letters only: birdFromAvatar reads it out of
// /avatars/birds/<id>.webp. Marks: crest:<kind>, tail, eye rx/ry, and every
// kind in MARKS (bird-composer.js), drawn in the order written.

const SPECIES = `
scarletmacaw|Scarlet macaw|round #d8262c|bighook #efe6d8|spectacles #f4f1e8
blueyellowmacaw|Blue-and-yellow macaw|round #2a7fc4|bighook #26272b|breast #f2c12e|spectacles #f4f1e8
militarymacaw|Military macaw|round #5c9a3c|bighook #2b2c30|forehead #d8343a|spectacles #f1ece2
cockatoo|Sulphur-crested cockatoo|squat #f4f2ec|hook #2e3034|crest:fan #f3d02e
galah|Galah|round #e8758f|hook #eee5d6|cap #f6cbd6
cockatiel|Cockatiel|tall #b9b7b0|small #8c8a86|crest:plume #e9c63a|face #f2cf3a|cheek #e8753a
budgerigar|Budgerigar|round #6cc04a|drop #e3c88f|hood #f3df3a|cheek #3b5fc0|spots #26272b
rainbowlorikeet|Rainbow lorikeet|round #3f9b45|hook #e8432e|hood #3456b8|breast #f07a2a
eclectus|Eclectus parrot|round #3fae49|bighook #f39b2b|belly #d63a3a
africangrey|African grey parrot|round #9a9da3|hook #26272b|spectacles #e9e8e4
sunparakeet|Sun parakeet|round #f6b51e|hook #2b2c30|hood #f07a24
kaka|Kākā/Forest parrot|round #7a5a3a|hook #5a5e64|cap #b8b4a4|bib #c4552a
kakariki|Kākāriki/Red-crowned parakeet|round #4fa34a|hook #8a9aa8|cap #d8343a
easternrosella|Eastern rosella|round #d8302f|hook #efe6d8|breast #f3d33b|cheek #f4f1e8
crimsonrosella|Crimson rosella|round #c9232c|hook #efe6d8|cheek #3a6fd0
lovebird|Rosy-faced lovebird|round #5fb64a|drop #f0dcb0|face #f28a8f
yellowcrownedamazon|Yellow-crowned amazon|round #4c9a3c|hook #d9c7a8|cap #f2d33b
monkparakeet|Monk parakeet|round #77b552|hook #f0c88a|breast #c8ccc4
ringneck|Rose-ringed parakeet|round #7ac35a|hook #d8343a|collar #2b2c30
palmcockatoo|Palm cockatoo|squat #3a3b40|bighook #1d1e21|crest:fan #3a3b40|cheek #d8343a
ganggang|Gang-gang cockatoo|round #7d8088|hook #e8e0d0|crest:plume #d43a3a|hood #d43a3a
goldenconure|Golden parakeet|round #f6c81e|hook #e8d8c0
peregrine|Peregrine falcon|round #5b6573|drop #3a3d44|hood #2a2d33|bib #efeae0|eyering #f2c12e
kestrel|American kestrel|round #c8743a|drop #4a5262|cap #6d84b8|cheek #f4f1e8|moustache #26272b
goldeneagle|Golden eagle|round #6b4a2c|hook #f0b72a|cap #c8913c
osprey|Osprey|round #f2efe8|drop #26272b|crown #5a4632|stripe #4a3a2c
redtailedhawk|Red-tailed hawk|round #8a5a36|drop #3a3530|bib #f1e6d4|streaks #6b4426
barnowl|Barn owl|wide #d8a868|drop #e6c8a0|face #f6f1e8
snowyowl|Snowy owl|wide #f3f2ee|drop #3a3b40|spots #3a3b40|spectacles #f2c12e
greathornedowl|Great horned owl|wide #8a6a4a|drop #2a2a2a|crest:horns #5e4632|disc #d29a5a|throat #f0ebe0
burrowingowl|Burrowing owl|round #a07a52|small #c8b89a|spots #efe6d6|spectacles #f2c12e|brow #f4f1e8
eagleowl|Eurasian eagle-owl|wide #a0784c|drop #3a3530|crest:horns #6d5034|spectacles #f08a24
tawnyowl|Tawny owl|wide #9a6a3e|drop #d8c8a0|disc #c49464
secretarybird|Secretary bird|side #c8ccd0|sidehook #9aa0a8|crest:swept #26272b|spectacles #f08a24
condor|Andean condor|round #26272b|hook #d9cbb0|hood #8a5a50
kingvulture|King vulture|round #f2eee8|hook #d8343a|crest:comb #f08a24|hood #e8743a
philippineeagle|Philippine eagle|squat #c8a878|bighook #4e5a6a|crest:fan #8a6a40|bib #f2ede2
karearea|Kārearea/New Zealand falcon|round #4a4038|drop #f2c12e|bib #e8d8bc|moustache #1d1e21
kahu|Kāhu/Swamp harrier|round #8a6c48|drop #3a3530|face #c8a878
stellerseagle|Steller's sea eagle|round #3a3330|bighook #f2a51c|patches #f4f1e8
caracara|Crested caracara|round #f2ede2|hook #a8c0d0|cap #1d1e21|face #e8743a
europeanrobin|European robin|round #8a7558|tri #3a3530|front #e8743a
europeangoldfinch|European goldfinch|round #e9e2d6|cone #e9d8c0|cap #26272b|mask #d8343a
americangoldfinch|American goldfinch|round #f6d12a|cone #f0a868|cap #26272b
housesparrow|House sparrow|round #a8784c|cone #3a3a3a|cap #8a8e94|cheek #e8e2d6|throat #2a2a2c
songthrush|Song thrush|round #a08060|tri #6b5a4a|bib #f2e8d6|spots #5a4030
blackbird|Common blackbird|round #26272b|tri #f2a51c|eyering #f2b31c
starling|Common starling|round #3a3d4a|tri #f2c12e|spots #e8e0c8
myna|Common myna|round #6b4a3a|tri #f2c12e|hood #26272b|eyering #f2c12e
barnswallow|Barn swallow|round #2d3e7a|small #26272b|belly #f2e8d8|throat #c8402c
bluetit|Blue tit|round #f2d33b|small #3a3a3a|cap #3e7cc6|stripe #1f2a44|cheek #f4f1e8
greattit|Great tit|round #f2d33b|small #2a2a2a|hood #1d1e21|cheek #f4f1e8|tie #1d1e21
mockingbird|Northern mockingbird|round #9aa0a6|tri #2a2a2a|stripe #4a4e54|bib #ece9e2
easternbluebird|Eastern bluebird|round #3d6fc8|small #2a2a2a|breast #d9772f
indigobunting|Indigo bunting|round #2f4fb8|cone #8a9aa8
paintedbunting|Painted bunting|round #d8343a|cone #7a7d84|hood #3a54c0|eyering #d8343a
scarlettanager|Scarlet tanager|round #d8262c|cone #c8b89a
westerntanager|Western tanager|round #f2d33b|cone #c8b48a|hood #e8452c
baltimoreoriole|Baltimore oriole|round #f08a24|tri #7a7d84|hood #1d1e21
redwingedblackbird|Red-winged blackbird|round #26272b|tri #5a5b60|patches #d8262c
cedarwaxwing|Cedar waxwing|round #b89a74|small #2a2a2a|crest:peak #b89a74|mask #1d1e21|belly #ecd88a
flicker|Northern flicker|round #b89a7a|tri #3a3a3a|cap #8a8e94|moustache #d8343a|spots #1d1e21
downywoodpecker|Downy woodpecker|side #f2efe8|short #4a4b50|cap #26272b|crown #d8343a|stripe #26272b
pileatedwoodpecker|Pileated woodpecker|side #26272b|dagger #5a5b60|crest:peak #d8343a|brow #f4f1e8|moustache #d8343a
redheadedwoodpecker|Red-headed woodpecker|side #f4f1e8|short #4a4b50|hood #d0232c
acornwoodpecker|Acorn woodpecker|round #26272b|tri #6a6b70|crown #d8343a|forehead #f4f1e8|eyering #f4f1e8
greenwoodpecker|Green woodpecker|side #6b9a3c|dagger #4a4b50|cap #d8343a|stripe #26272b
stellersjay|Steller's jay|round #2a3a6a|tri #26272b|crest:peak #1d1e21|hood #1d1e21|brow #8ab0e8
eurasianjay|Eurasian jay|round #c8a090|tri #26272b|crest:tuft #e8dcd0|moustache #1d1e21|patches #3a6fd0
eurasianmagpie|Eurasian magpie|round #1d1e21|tri #4a4b50|belly #f4f1e8
australianmagpie|Australian magpie|side #1d1e21|dagger #d8d4cc|belly #f4f1e8
raven|Common raven|side #1d1e21|sidecone #3d3e44
hoodedcrow|Hooded crow|round #9aa0a6|tri #2a2a2a|hood #1d1e21
titmouse|Tufted titmouse|round #a8aeb6|small #3a3a3a|crest:peak #a8aeb6|bib #efe9e2
whitebreastednuthatch|White-breasted nuthatch|side #7a8aa0|short #3a3d44|front #f2efe8|cap #1d1e21
wren|Eurasian wren|round #9a6a44|small #6b5040|tail #8a5c3a|brow #e8d8b8
goldcrest|Goldcrest|round #9aa84a|small #3a3a3a|crown #f2c12e
bullfinch|Eurasian bullfinch|round #e8686a|cone #1d1e21|cap #1d1e21
chaffinch|Common chaffinch|round #c88a6a|cone #9aa0a8|cap #7a8aa8
hawfinch|Hawfinch|round #c88a5a|thick #a8a8b0|cap #a8643a|collar #9aa0a8
zebrafinch|Zebra finch|round #a8a8a8|cone #e8432e|cheek #e8843a|moustache #1d1e21
gouldianfinch|Gouldian finch|round #5fb64a|cone #f0dcc8|face #d8343a|bib #8a4ab8
javasparrow|Java sparrow|round #8a909a|cone #e86a7a|cap #1d1e21|cheek #f4f1e8|eyering #e86a7a
canary|Canary|round #f6dc3a|cone #f2c8a0
housefinch|House finch|round #9a7a5a|cone #a8a0a0|front #d8343a|streaks #7a5a3a
junco|Dark-eyed junco|round #5a5e66|cone #e8d8c8|belly #f2efe8
yellowwarbler|Yellow warbler|round #f2d33b|small #5a4a3a|streaks #c8582c
yellowthroat|Common yellowthroat|round #8a8a3a|small #2a2a2a|mask #1d1e21|breast #f2d33b
silvereye|Tauhou/Silvereye|round #7a9a3a|small #3a3a3a|eyering #f4f1e8|belly #c8b8a0
bellbird|Korimako/Bellbird|round #6b8a3a|tri #26272b|hood #5a5a7a
hihi|Hihi/Stitchbird|round #26272b|small #5a5b60|ear #f4f1e8|bib #e8b83a
tieke|Tīeke/Saddleback|round #1d1e21|tri #4a4b50|wattle #e8743a
kokako|Kōkako/Blue-wattled crow|round #5a6a7a|tri #26272b|mask #1d1e21|wattle #3a6fd0
rifleman|Tītipounamu/Rifleman|round #9ab83a|small #3a3a3a|brow #f4f1e8
tomtit|Miromiro/Tomtit|round #1d1e21|small #5a5b60|bib #f2e8c8
mohua|Mohua/Yellowhead|round #f2d33b|small #3a3a3a|belly #efe6c8
weka|Weka/Woodhen|side #8a6a44|short #c8a070|streaks #5a4630
kaki|Kakī/Black stilt|sidesmall #1d1e21|needle #3a3b40|eyering #d8343a
whio|Whio/Blue duck|side #6a7a8a|bill #e8e2d6|spots #8a4a3a
pateke|Pāteke/Brown teal|side #7a5a3a|bill #3a3a3a|eyering #f4f1e8
putangitangi|Pūtangitangi/Paradise shelduck|side #8a4a2c|bill #26272b|hood #f4f1e8
korora|Kororā/Little penguin|tall #4a6a9a|tri #26272b|breast #f4f1e8
hoiho|Hoiho/Yellow-eyed penguin|tall #6a7a8a|tri #d8c8b8|stripe #f2d33b|breast #f4f1e8
tawaki|Tawaki/Fiordland penguin|tall #2a2e36|tri #e8743a|brow #f2d33b|bib #f4f1e8
toroa|Toroa/Albatross|side #f4f1e8|sidehook #f0c8a0|brow #6a6e76
kuaka|Kuaka/Bar-tailed godwit|sidesmall #c8a070|upturn #d8889a|streaks #8a6a44
torea|Tōrea/Oystercatcher|side #1d1e21|dagger #e8432e|belly #f4f1e8|eyering #e8432e
matuku|Matuku/Bittern|sidesmall #a8844c|dagger #d8b85a|streaks #6a4a2c
kawau|Kawau/Shag|side #1d1e21|sidehook #8a8e94|throat #f2c12e
kotuku|Kōtuku/White heron|sidesmall #f4f1e8|dagger #f2c12e
tara|Tara/White-fronted tern|side #e8ecee|dagger #1d1e21|cap #1d1e21
karoro|Karoro/Black-backed gull|side #f4f1e8|sidehook #f2c12e|eyering #f2c12e
tuturiwhatu|Tūturiwhatu/Dotterel|side #c8b090|short #26272b|bib #e8843a
keelbilledtoucan|Keel-billed toucan|sidesmall #1d1e21|big #7cc04a|breast #f2d33b
aracari|Collared aracari|sidesmall #2a4a2a|big #e8d8b0|hood #1d1e21|bib #f2d33b
quetzal|Resplendent quetzal|round #2fa86a|small #f2c12e|crest:mohawk #2fa86a|belly #d8262c
hoatzin|Hoatzin|side #a8743a|short #3a3a3a|crest:spray #8a5a2a|spectacles #3a8ad0
cockoftherock|Andean cock-of-the-rock|side #f0641e|short #f2c12e|crest:fan #f0641e
bluefootedbooby|Blue-footed booby|side #d8c8a8|dagger #5a8ab8|streaks #8a7a64
scarletibis|Scarlet ibis|sidesmall #e8432e|curve #c8302c
spoonbill|Roseate spoonbill|sidesmall #f08aa6|spoon #c8c0b0
saffronfinch|Saffron finch|round #f6c81e|cone #c8b8a0|cap #f08a24
ticotico|Rufous-collared sparrow|round #a08868|cone #5a5a5a|crest:tuft #8a8e94|collar #c8743a
paradisetanager|Paradise tanager|round #1d1e21|small #4a4b50|hood #7ad84a|bib #3a8ad0
seriema|Red-legged seriema|side #c8b8a0|short #d8343a|crest:tuft #8a7a64|eyering #3a6fd0
guiracuckoo|Guira cuckoo|side #e8d8b8|short #f2c12e|crest:mohawk #d8743a|streaks #6a5a44
manakin|Swallow-tailed manakin|round #3a7ad0|small #26272b|hood #1d1e21|crown #d8262c
jabiru|Jabiru|sidesmall #f4f1e8|dagger #1d1e21|hood #1d1e21
jacana|Wattled jacana|side #5a2a1e|short #f2c12e|forehead #d8343a
motmot|Blue-crowned motmot|round #4fa04a|tri #26272b|crown #3a6fd0|mask #1d1e21
jacamar|Rufous-tailed jacamar|sidesmall #3a9a5a|needle #1d1e21|bib #c8582c|throat #f4f1e8
blackneckedswan|Black-necked swan|side #f4f1e8|bill #7a8a9a|hood #1d1e21|forehead #d8343a
magellanicpenguin|Magellanic penguin|tall #2a2e36|tri #3a3b40|brow #f4f1e8|breast #f4f1e8
incatern|Inca tern|side #5a5e6a|short #d8343a|moustache #f4f1e8
vermilionflycatcher|Vermilion flycatcher|round #e8302a|small #26272b|stripe #4a3530
greenhoneycreeper|Green honeycreeper|round #3ab89a|tri #f2c12e|hood #1d1e21
redleggedhoneycreeper|Red-legged honeycreeper|round #3a4ad0|tri #26272b|crown #6ad8f0|stripe #1d1e21
shoebill|Shoebill|wide #8a9aa8|bighook #c8b890|crest:tuft #8a9aa8
greycrownedcrane|Grey crowned crane|side #9aa0a8|short #3a3a3a|crest:spray #e8c86a|cap #1d1e21|cheek #f4f1e8|wattle #d8343a
redcrownedcrane|Red-crowned crane|sidesmall #f4f1e8|dagger #8a9a6a|crown #d8343a|breast #1d1e21
lilacroller|Lilac-breasted roller|round #8aa8c8|tri #26272b|cap #7ac0a8|breast #b07ab8
hoopoe|Eurasian hoopoe|side #d8a070|curve #3a3a3a|crest:fan #c88a58
groundhornbill|Southern ground hornbill|side #1d1e21|big #3a3b40|spectacles #d8343a|wattle #d8343a
greathornbill|Great hornbill|sidesmall #1d1e21|big #f2c12e|collar #f2e6a8|casque #f2a51c
malachitekingfisher|Malachite kingfisher|round #3a7ad0|long #d8343a|crest:tuft #3a9ab0|breast #e8843a
commonkingfisher|Common kingfisher|side #2a8ad0|dagger #26272b|breast #e8843a|cheek #e8843a
kookaburra|Laughing kookaburra|side #e8e0cc|dagger #3a3a3a|cap #8a6a4c|stripe #6a4a2c
beeeater|European bee-eater|side #3ab0a0|curve #26272b|cap #a8582c|stripe #1d1e21|throat #f2d33b
fairywren|Superb fairywren|round #8a7a64|small #26272b|cap #4ac0e8|stripe #1d2a5a
emu|Emu|side #6a5a4a|short #3a3a3a|front #5a6a8a
cassowary|Southern cassowary|tall #1d1e21|tri #4a4b50|crest:helmet #a8846a|hood #3a7ad0|wattle #d8262c
ostrich|Ostrich|sidesmall #c8b8a8|short #e8b8a0|collar #f4f1e8|eyering #3a3530
mandarinduck|Mandarin duck|side #e8743a|bill #d8343a|cap #5a3a7a|brow #f4f1e8|cheek #f2a560
mallard|Mallard|side #2a7a4a|bill #f2c12e|collar #f4f1e8
woodduck|Wood duck|side #2a5a4a|bill #d8343a|crest:swept #2a5a4a|brow #f4f1e8|eyering #d8343a
muteswan|Mute swan|side #f4f1e8|bill #f08a24|forehead #1d1e21
blackswan|Black swan|side #26272b|bill #d8262c|eyering #d8262c
canadagoose|Canada goose|side #3a3530|bill #1d1e21|cheek #f4f1e8|belly #c8b8a0
tuftedpuffin|Tufted puffin|round #1d1e21|thick #f08a24|crest:swept #f2d33b|face #f4f1e8
gannet|Northern gannet|side #f4f1e8|dagger #a8b8c8|cap #f2d88a|eyering #3a6fd0
brownpelican|Brown pelican|side #c8c0b0|pouch #8a7a6a #6a5a4a|cap #f2e8c0
australianpelican|Australian pelican|side #f4f1e8|pouch #f0b8a0 #e89aa0|eyering #f2c12e
frigatebird|Great frigatebird|side #1d1e21|sidehook #5a5e66|breast #d8262c
emperorpenguin|Emperor penguin|tall #1d1e21|tri #f08a24|ear #f2c12e|breast #f4f1e8
rockhopper|Rockhopper penguin|tall #26272b|tri #d8343a|crest:swept #f2d33b|brow #f2d33b|breast #f4f1e8
gentoo|Gentoo penguin|tall #2a2e36|tri #f08a24|brow #f4f1e8|breast #f4f1e8
adelie|Adélie penguin|tall #1d1e21|tri #3a3b40|eyering #f4f1e8|breast #f4f1e8
africanpenguin|African penguin|tall #1d1e21|tri #26272b|brow #f4f1e8|breast #f4f1e8|spots #1d1e21
peafowl|Indian peafowl|round #2a5ab8|tri #c8b8a0|crest:wisp #2a5ab8|brow #f4f1e8
goldenpheasant|Golden pheasant|round #d8262c|tri #f2c12e|hood #f2c12e
pheasant|Common pheasant|side #2a5a4a|short #d8c8a0|spectacles #d8262c|collar #f4f1e8
turkey|Wild turkey|round #5a7ab8|tri #c8b8a0|wattle #d8262c|forehead #d8262c
rooster|Junglefowl/Rooster|side #c8743a|short #f2c12e|crest:comb #d8262c|wattle #d8262c
quail|California quail|round #7a8090|small #26272b|crest:plume #26272b|brow #f4f1e8
guineafowl|Helmeted guineafowl|round #3a3e4a|tri #d8c8b0|crest:helmet #c8a86a|spots #f4f1e8|wattle #d8343a
rockpigeon|Rock pigeon|round #8a92a0|tri #3a3b40|collar #5aa88a|eyering #f08a24
mourningdove|Mourning dove|round #c8b098|small #3a3a3a|eyering #8ab0d8
crownedpigeon|Victoria crowned pigeon|round #6a8ab8|tri #3a3b40|crest:spray #a8c0e8|stripe #1d2a4a|belly #8a3a5a
sacredibis|Sacred ibis|sidesmall #f4f1e8|curve #1d1e21|hood #1d1e21
greyheron|Grey heron|sidesmall #a8aeb6|dagger #f2c12e|crest:swept #1d1e21|stripe #1d1e21
nightheron|Black-crowned night heron|side #a8aeb6|dagger #26272b|crest:swept #f4f1e8|cap #2a3a4a|eyering #d8262c
marabou|Marabou stork|side #d8b8a8|dagger #c8c0b0|collar #f4f1e8
whitestork|White stork|sidesmall #f4f1e8|dagger #d8343a
loon|Common loon|side #1d1e21|dagger #26272b|collar #f4f1e8|spectacles #d8262c
crestedgrebe|Great crested grebe|side #e8e0d4|dagger #d8889a|crest:swept #3a2e28|cap #3a2e28|cheek #d8743a
annashummingbird|Anna's hummingbird|sidesmall #4a9a5a|needle #1d1e21|hood #d83a7a
swordbill|Sword-billed hummingbird|sidesmall #3a7a4a|needle #26272b|cap #8a6a3a
sunbird|Purple sunbird|sidesmall #3a2a6a|curve #1d1e21|breast #6a3ab8
cuckoo|Common cuckoo|round #8a929c|small #3a3a3a|belly #efe9e2|eyering #f2c12e
frogmouth|Tawny frogmouth|wide #8a8278|drop #6a6058|streaks #5a5048|spectacles #f2c12e
swift|Common swift|round #3a3530|small #6a6560|eyering #e8e0d4
skylark|Eurasian skylark|round #a88a64|small #6a5a44|crest:tuft #8a6c48|streaks #6a5038
nightingale|Common nightingale|round #a07a58|small #6a5040|belly #e8dcc8
bluethroat|Bluethroat|round #8a7058|small #3a3a3a|breast #3a6fd0|belly #e8dcc8|brow #f4f1e8
leiothrix|Red-billed leiothrix|round #7a8a3a|small #d8262c|throat #f2c12e|bib #e8843a
longtailedtit|Long-tailed tit|round #f2ede8|small #26272b|tail #3a3a3a|brow #1d1e21|cheek #f2c8c8
beardedreedling|Bearded reedling|round #c8a07a|small #f2a51c|cap #a8b0c0|moustache #1d1e21
bulbul|Red-whiskered bulbul|round #8a6a50|small #26272b|crest:peak #1d1e21|cap #1d1e21|cheek #f4f1e8|ear #d8262c
greenmagpie|Common green magpie|round #4ab86a|tri #d8262c|stripe #1d1e21|eyering #d8262c
goldenoriole|Eurasian golden oriole|round #f2d33b|tri #d8445a|stripe #1d1e21
monal|Himalayan monal|round #3a8a6a|hook #5a5e66|crest:wisp #3a8a6a|spectacles #3a7ad0
whitethroatedkingfisher|White-throated kingfisher|side #8a4a2c|dagger #d8262c|throat #f4f1e8|cap #6a3a24
hoodedpitta|Hooded pitta|round #4ab86a|small #26272b|hood #1d1e21|cap #8a5a2a
avocet|Pied avocet|sidesmall #f4f1e8|upturn #1d1e21|cap #1d1e21
stilt|Black-winged stilt|sidesmall #f4f1e8|needle #1d1e21|cap #3a3b40|eyering #d8262c
curlew|Eurasian curlew|sidesmall #b8987a|curve #5a4a3a|streaks #6a5038
killdeer|Killdeer|side #a8845a|short #1d1e21|collar #1d1e21|brow #f4f1e8|eyering #e8432e
lapwing|Northern lapwing|side #2a5a4a|short #26272b|crest:swept #1d1e21|cheek #f4f1e8|belly #f4f1e8
woodcock|Eurasian woodcock|side #b08a5a|dagger #8a6a4a|cap #6a4a2c|eye 2.6/5.6
silvergull|Tarāpunga/Red-billed gull|side #f4f1e8|short #d8262c|eyering #d8262c
arctictern|Arctic tern|side #e8ecee|dagger #d8262c|cap #1d1e21
bowerbird|Satin bowerbird|round #2a2a5a|tri #e8e0a8|spectacles #6a5ad0
noisyminer|Noisy miner|round #a8aeb6|tri #f2c12e|cap #1d1e21|spectacles #f2c12e
williewagtail|Willie wagtail|round #1d1e21|small #5a5b60|brow #f4f1e8|belly #f4f1e8
spinifexpigeon|Spinifex pigeon|round #c88a5a|small #3a3a3a|crest:peak #c88a5a|spectacles #d8262c
meadowlark|Western meadowlark|round #a88a5a|tri #6a6a6a|breast #f2d33b|collar #1d1e21
beltedkingfisher|Belted kingfisher|side #5a7ab0|dagger #26272b|crest:tuft #5a7ab0|collar #f4f1e8
catbird|Grey catbird|round #7a7e86|small #26272b|cap #1d1e21
mountainbluebird|Mountain bluebird|round #7ab8e8|small #26272b|belly #c8e0f0
sandhillcrane|Sandhill crane|sidesmall #a8aeb6|dagger #3a3b40|cap #d8262c|cheek #f4f1e8
harlequinduck|Harlequin duck|side #3a4a6a|bill #3a3b40|brow #f4f1e8|cheek #f4f1e8|ear #f4f1e8
hoodedmerganser|Hooded merganser|side #1d1e21|short #4a4b50|crest:mohawk #f4f1e8|cheek #f4f1e8
ruddyduck|Ruddy duck|side #8a3a2a|bill #5aa0e0|cap #1d1e21|cheek #f4f1e8
shoveler|Northern shoveler|side #2a6a4a|bill #3a3b40|spectacles #f2c12e
whitewagtail|White wagtail|round #f4f1e8|small #26272b|cap #1d1e21|bib #1d1e21
greenfinch|European greenfinch|round #8aa83a|cone #e8d8c8
siskin|Eurasian siskin|round #c8d83a|small #3a3a3a|cap #1d1e21
linnet|Common linnet|round #a8846a|cone #6a6a6a|forehead #d8343a|breast #e8a8a0
yellowhammer|Yellowhammer|round #f2d33b|cone #8a9aa8|streaks #a8743a
redstart|Common redstart|round #8a929c|small #26272b|mask #1d1e21|forehead #f4f1e8|breast #e8743a
dipper|White-throated dipper|round #4a3a30|small #26272b|breast #f4f1e8
eurasiannuthatch|Eurasian nuthatch|side #7a8aa0|short #3a3d44|stripe #1d1e21|belly #e8b88a
jackdaw|Western jackdaw|round #3a3d44|small #1d1e21|collar #a8aeb6|eyering #e8ecee
redkite|Red kite|round #b8643a|drop #f2c12e|hood #d8d8d0
capercaillie|Western capercaillie|round #2a2e36|drop #e8e0d0|brow #d8262c|throat #1d1e21
ptarmigan|Willow ptarmigan|round #f4f1e8|small #26272b|brow #d8262c
crestedibis|Crested ibis|sidesmall #f4e8e4|curve #1d1e21|crest:swept #f4e8e4|face #d8343a
barbet|Blue-throated barbet|round #4ab84a|tri #c8c8c0|face #4a9ad8|crown #d8262c
shrike|Red-backed shrike|round #a8aeb6|drop #26272b|mask #1d1e21|belly #f2d8d0
bluemagpie|Red-billed blue magpie|round #3a6ab8|tri #d8262c|hood #1d1e21|crown #e8ecee
superbstarling|Superb starling|round #3a7ab8|tri #26272b|belly #e8843a|collar #f4f1e8|spectacles #f2e6a8
redbishop|Southern red bishop|round #e8432e|cone #1d1e21|mask #1d1e21|belly #1d1e21
villageweaver|Village weaver|round #f2c12e|cone #1d1e21|hood #1d1e21
quelea|Red-billed quelea|round #c8a07a|cone #e8432e|face #1d1e21
hamerkop|Hamerkop|side #8a6a44|short #26272b|crest:swept #8a6a44
turaco|Knysna turaco|round #4ab84a|small #d8262c|crest:peak #4ab84a|brow #f4f1e8|spectacles #d8262c
carminebeeeater|Carmine bee-eater|side #d8344a|curve #1d1e21|stripe #1d1e21|throat #e8607a
kagu|Kagu|side #c8ccd0|short #e8743a|crest:swept #a8aeb6
wilsonsbirdofparadise|Wilson's bird-of-paradise|round #1d1e21|small #4a4b50|crown #3a8ad0|collar #f2d33b
birdofparadise|Greater bird-of-paradise|round #8a5a2a|small #8ab0c8|tail #f2d88a|hood #f2d33b|bib #2a8a5a
redcrestedcardinal|Red-crested cardinal|round #a8aeb6|cone #f0e0c8|crest:peak #d8262c|hood #d8262c|breast #f4f1e8
rosebreastedgrosbeak|Rose-breasted grosbeak|round #1d1e21|thick #f0e6d4|belly #f4f1e8|tie #d8343a
eveninggrosbeak|Evening grosbeak|round #c8a82a|thick #d8e0a0|cap #1d1e21|brow #f2d33b
blackburnianwarbler|Blackburnian warbler|round #2a2a2a|small #4a4b50|face #f08a24|stripe #1d1e21
scarletrobin|Scarlet robin|round #26272b|small #5a5b60|breast #d8343a|forehead #f4f1e8
snowbunting|Snow bunting|round #f4f1e8|small #26272b|cap #c8a07a
razorbill|Razorbill|side #1d1e21|sidehook #3a3b40|belly #f4f1e8|brow #f4f1e8
smew|Smew|side #f4f1e8|bill #5a5e66|spectacles #1d1e21|crest:mohawk #f4f1e8
goldeneye|Common goldeneye|side #1f3a2e|bill #1d1e21|cheek #f4f1e8|spectacles #f2c12e
shelduck|Common shelduck|side #2a5a3a|bill #d8262c|collar #b5673a|belly #f4f1e8
egyptiangoose|Egyptian goose|side #c8b090|bill #e8a0a0|spectacles #8a4a2a
barnaclegoose|Barnacle goose|side #f4f1e8|bill #1d1e21|cap #1d1e21|breast #1d1e21
barheadedgoose|Bar-headed goose|side #f4f1e8|bill #f2c12e|crown #1d1e21|belly #9aa0a8
baldibis|Northern bald ibis|sidesmall #26272b|curve #d8343a|crest:swept #26272b|hood #d8343a
rhinohornbill|Rhinoceros hornbill|sidesmall #1d1e21|big #f2c12e|casque #e8432e|belly #f4f1e8
piedkingfisher|Pied kingfisher|side #f4f1e8|dagger #1d1e21|cap #1d1e21|spots #1d1e21
bateleur|Bateleur|round #1d1e21|hook #f2c12e|face #d8343a
lammergeier|Bearded vulture|round #e8a86a|hook #8a8e94|stripe #1d1e21|moustache #1d1e21|eyering #d8262c
spectacledowl|Spectacled owl|wide #4a3a2c|drop #e8e0c8|brow #f4f1e8|breast #e8d8a8|eyering #f4f1e8
screechowl|Eastern screech owl|squat #8a8e94|drop #3a3b40|crest:horns #6a6e74|spectacles #f2c12e
moorhen|Common moorhen|round #2a2e36|none|shield #d8262c
coot|Eurasian coot|round #1d1e21|none|shield #f4f1e8
purplegallinule|Purple gallinule|round #5a3ab8|none|shield #8ac0e8|belly #2a6a4a
greenwingedteal|Green-winged teal|side #8a4a2c|bill #1d1e21|stripe #2a8a5a
tiesangue|Tiê-sangue/Brazilian tanager|round #ed222e|tri #34363d|bib #b81229
tangara|Tangará/Blue manakin|round #2f99e8|tri #4b3d39|hood #22222b|cap #ed3040
sairasetecores|Saíra-sete-cores/Green-headed tanager|round #1bbec1|tri #1f2531|stripe #1b2132|collar #ef9d18|bib #294ecb
topetinho|Topetinho-vermelho/Tufted coquette|sidesmall #138756|needle #38322d|crest:fan #fe621a|cheek #fd9035
papagaio|Papagaio-verdadeiro/Turquoise-fronted amazon|round #40983a|hook #292834|cheek #ffde38|forehead #21c9cc
picapau|Pica-pau-amarelo/Cream-colored woodpecker|side #ffdd83|dagger #af8766|crest:peak #fdd577|moustache #e52e23
greenwingedmacaw|Red-and-green macaw|round #b81f2c|bighook #efe6d8|spectacles #f4f1e8|belly #2f8a4a
redfrontedmacaw|Red-fronted macaw|round #6fa83a|hook #2b2c30|forehead #e8432e|ear #e8432e
spixsmacaw|Spix's macaw|round #7fa8c8|hook #26272b|hood #b0c4d4
thickbilledparrot|Thick-billed parrot|round #4f9a3a|bighook #1d1e21|forehead #d8262c|eyering #f2c12e
hawkheadedparrot|Red-fan parrot|round #3f8a44|hook #2b2c30|crest:fan #a82c3a|hood #a8885a
senegalparrot|Senegal parrot|round #5aa03e|hook #3a3b40|hood #7a7c80|belly #f2a52a
pesquetsparrot|Pesquet's parrot|round #2a2a2e|bighook #1d1e21|belly #d8262c
nightparrot|Night parrot|squat #8aa03a|small #a89a78|spots #2f3a1e
pinkcockatoo|Pink cockatoo|round #f2c4c0|hook #e8dcc8|crest:fan #e8604a
redtailedblackcockatoo|Red-tailed black cockatoo|squat #1f2024|bighook #4a4c52|crest:mohawk #2a2b30
longbilledcorella|Long-billed corella|round #f4f1ea|bighook #d8ccb4|forehead #e8705a|eyering #a8b8c4
scarletchestedparrot|Scarlet-chested parrot|round #2f7ac8|drop #3a3b40|breast #d8262c|belly #f2d02e
turquoiseparrot|Turquoise parrot|round #4aa86a|drop #6a6c70|face #2fa8d0|belly #f2d02e
swiftparrot|Swift parrot|round #4fb05a|drop #c8a07a|forehead #d8262c|crown #3a5fc0
kingparrot|Australian king parrot|round #d8302a|hook #e8603a|breast #e8402e
hangingparrot|Vernal hanging parrot|round #4fb84a|small #e8503a|throat #4aa0d0
plumheadedparakeet|Plum-headed parakeet|round #7ac04a|hook #f2b03a|hood #b0406a|collar #26272b
gyrfalcon|Gyrfalcon|round #eceae4|drop #6a7480|spots #4a4e56|eyering #f2c12e
merlin|Merlin|round #6a7c94|drop #3a3d44|bib #e8d0b0|streaks #5a4030
hobby|Eurasian hobby|round #4a525e|drop #2a2d33|cheek #f4f1e8|moustache #1d1e21
lesserkestrel|Lesser kestrel|round #c87a48|drop #5a6068|hood #7a92b0
goshawk|Northern goshawk|round #6a7684|drop #2f3238|brow #f4f1e8|spectacles #e8602a
sparrowhawk|Eurasian sparrowhawk|round #64748a|drop #3a3d44|breast #e8a070|spectacles #f2b82e
harrier|Hen harrier|round #a8b2bc|drop #2f3238|bib #f2f0ea|spectacles #f2c12e
whitetailedeagle|White-tailed eagle|round #a08660|bighook #f2c43a|brow #6a4e30
crownedeagle|African crowned eagle|squat #4a4038|hook #2a2c30|crest:horns #3a302a|breast #d8a868
martialeagle|Martial eagle|squat #5a4a3e|hook #2f3238|bib #f2eee6|spectacles #f2c12e
longcrestedeagle|Long-crested eagle|round #2f2a28|hook #6a6e74|crest:wisp #1d1a19|spectacles #f2b82e
africanfisheagle|African fish eagle|round #f6f4ee|hook #3a3b40|belly #7a4026|forehead #f2c12e
brahminykite|Brahminy kite|round #f4f1ea|hook #c8d0b8|belly #a8542a
swallowtailedkite|Swallow-tailed kite|round #f6f5f1|small #1d1e21|belly #26272b
blackshoulderedkite|Black-shouldered kite|round #f1f1ee|drop #26272b|patches #26272b|spectacles #d8262c
griffonvulture|Griffon vulture|round #b08a5e|hook #8a8478|hood #efe8dc
boobookowl|Southern boobook|wide #6a4a34|drop #4a4640|spectacles #d8d060|spots #efe4d0
powerfulowl|Powerful owl|wide #5a4c40|drop #5a5c60|spectacles #f2c42e|breast #e8e0d0
greatgreyowl|Great grey owl|wide #8a8c8c|drop #e8c84a|disc #c4c6c4|eyering #f2c12e
longearedowl|Long-eared owl|wide #a87c4a|drop #2f2f32|crest:horns #5a4028|disc #e0a868
shortearedowl|Short-eared owl|wide #c49a64|drop #2f2f32|disc #ecd8b4|eyering #1d1e21
elfowl|Elf owl|squat #9a8a74|drop #b8b49c|brow #f4f1e8|spectacles #f2d02e
northernsawwhetowl|Northern saw-whet owl|squat #8a5a38|drop #2a2a2c|disc #f1e8da|eyering #f2c12e
pygmyowl|Eurasian pygmy owl|squat #7a5c44|small #e8d48a|brow #f4f1e8|spots #f1e8da
crestedowl|Crested owl|wide #6e4a30|drop #e8d050|crest:horns #f6f3ec
fishowl|Blakiston's fish owl|wide #8a6c4a|drop #8a8e90|crest:horns #5e4630|spectacles #f2c42e
milkyeagleowl|Verreaux's eagle-owl|wide #a8a49c|drop #d8d2c0|disc #e4e0d8|brow #e88a8a
nightjar|European nightjar|wide #7a6a54|small #2f2c28|streaks #d8c8a8|throat #f1e8da
potoo|Common potoo|wide #8c8070|small #3a342c|spectacles #f2c12e|streaks #4a4238
oilbird|Oilbird|round #8a4a2a|hook #b89a70|spots #f4f1e8
rubythroatedhummingbird|Ruby-throated hummingbird|sidesmall #2f9a54|needle #1d1e21|throat #c8203a|belly #ecebe4
raquettail|Booted racket-tail|sidesmall #2fa05a|needle #1d1e21|breast #5ac83a
marvellousspatuletail|Marvellous spatuletail|sidesmall #4a9a6a|needle #26272b|cap #5a3ac0|throat #2fc0b0
rufoushummingbird|Rufous hummingbird|sidesmall #d8742a|needle #1d1e21|throat #e8402e
longtailedsylph|Long-tailed sylph|sidesmall #2f8a5a|needle #1d1e21|cap #4ad08a|throat #3a4ad0
fierythroatedhummingbird|Fiery-throated hummingbird|sidesmall #1f8a6a|needle #26272b|cap #2a4ad0|throat #f06a2a
crimsonsunbird|Crimson sunbird|sidesmall #c8202e|curve #26272b|cap #2a6a5a|moustache #4a2a9a
malachitesunbird|Malachite sunbird|sidesmall #1fa06a|curve #1d1e21|cap #28c088
orangebreastedsunbird|Orange-breasted sunbird|sidesmall #2f8a5a|curve #1d1e21|breast #7a4ac0|belly #f28a2a
akohekohe|ʻĀkohekohe/Crested honeycreeper|round #26272b|tri #1d1e21|crest:mohawk #e8e2d6|spots #e8602a
apapane|ʻApapane|sidesmall #b81e26|curve #2a2c30|belly #ecebe4
nene|Nēnē/Hawaiian goose|side #c8a470|bill #1d1e21|cap #1d1e21|cheek #e8c890
flowerpecker|Scarlet-headed flowerpecker|squat #3a4a68|small #1d1e21|hood #e0302a|belly #ecebe4
mistletoebird|Mistletoebird|squat #26345a|small #1d1e21|breast #e0302a|belly #ecebe4
spangledcotinga|Spangled cotinga|round #22b8e0|tri #26272b|throat #a0287a
pompadourcotinga|Pompadour cotinga|round #8a1e4a|tri #3a3b40|spectacles #f4f1e8
threewattledbellbird|Three-wattled bellbird|round #a05a2c|tri #1d1e21|hood #f6f4ee|wattle #1d1e21
umbrellabird|Long-wattled umbrellabird|round #1f2024|thick #2f3238|crest:mohawk #2a2c32|wattle #2a2c32
capuchinbird|Capuchinbird|round #a05c2c|thick #2a2c30|hood #8a9aa4
redcappedmanakin|Red-capped manakin|squat #1d1e21|small #d8c8b0|hood #e8302a|spectacles #f4f1e8
wiretailedmanakin|Wire-tailed manakin|squat #1d1e21|small #4a4c52|cap #d8262c|breast #f2d02e
araripemanakin|Soldadinho-do-araripe/Araripe manakin|round #f6f5f1|small #26272b|crest:mohawk #e0302a|cap #e0302a
goldencollaredmanakin|Golden-collared manakin|squat #f2c82e|small #1d1e21|cap #1d1e21|belly #7a9a3a
royalflycatcher|Royal flycatcher|round #a87a4a|long #3a3530|crest:fan #e8502a|belly #e8c88a
forktailedflycatcher|Tesourinha/Fork-tailed flycatcher|round #a8b0b8|tri #1d1e21|cap #1d1e21|bib #f6f5f1
scissortailedflycatcher|Scissor-tailed flycatcher|round #c4c8cc|tri #26272b|belly #f0a088|patches #e8604a
kingbird|Eastern kingbird|round #3a3e46|tri #1d1e21|breast #f4f3ee
phoebe|Say's phoebe|round #8a827a|tri #1d1e21|belly #d88a54
burnishedbufftanager|Saíra-amarela/Burnished-buff tanager|round #e0b458|tri #26272b|mask #1d1e21|breast #4ac0b8
sevencoloredtanager|Pintor-verdadeiro/Seven-coloured tanager|round #2ac0a8|tri #1d1e21|breast #2a4ad0|belly #f28a2a
goldenhoodedtanager|Golden-hooded tanager|round #26272b|tri #1d1e21|hood #f2c02e|belly #3ac0d8
bluegreytanager|Sanhaçu-cinzento/Blue-grey tanager|round #8ab4cc|cone #5a6a78|crown #a8c8d8
magpietanager|Tietinga/Magpie tanager|round #1f2024|tri #f2a52a|belly #f4f3ee|spectacles #f2c02e
swallowtanager|Saí-andorinha/Swallow tanager|round #2ab8d8|thick #1d1e21|mask #1d1e21|belly #f4f3ee
bluedacnis|Saí-azul/Blue dacnis|round #2a8ae0|tri #3a3b40|throat #1d1e21|crown #3aa0f0
bananaquit|Cambacica/Bananaquit|squat #4a4c50|tri #1d1e21|brow #f6f5f1|breast #f2d02e
euphonia|Gaturamo/Purple-throated euphonia|squat #2a2a5a|cone #2f3034|forehead #f2c82e|belly #f2c82e
greatantshrike|Choró-boi/Great antshrike|round #1d1e21|thick #2a2c30|breast #f4f3ee|spectacles #d8262c
antpitta|Chestnut-crowned antpitta|squat #7a6a48|tri #3a3530|cap #b0582a|belly #f2efe6
ocellatedantbird|Ocellated antbird|round #b8703a|tri #1d1e21|face #3aa8d8|throat #1d1e21
eleganttrogon|Elegant trogon|round #1f7a54|thick #f2d02e|breast #f4f3ee|belly #d8302a
cubantrogon|Tocororo/Cuban trogon|round #3a5ac0|thick #d84a3a|breast #ecebe4|belly #d8302a
puertoricantody|San Pedrito/Puerto Rican tody|squat #4fc04a|long #e0503a|throat #d8262c|belly #f0ecd8
toucanbarbet|Toucan barbet|round #7a94a8|thick #e8d078|cap #1d1e21|breast #e0482a
platebilledtoucan|Plate-billed mountain toucan|side #8aa4b8|big #26272b|cap #1d1e21|spectacles #f2c82e
emeraldtoucanet|Emerald toucanet|side #3fae5a|big #f2c82e|throat #3a5ac0
curlcrestedaracari|Curl-crested aracari|side #f2d85a|big #e8dcc0|crest:mohawk #1d1e21|collar #d8302a
channelbilledtoucan|Tucano-de-bico-preto/Channel-billed toucan|side #1d1e21|big #2a2c32|breast #f28a2a|spectacles #4ac0e0
blackwoodpecker|Black woodpecker|side #1f2024|dagger #e0dcc8|cap #d8262c
goldenfrontedwoodpecker|Golden-fronted woodpecker|side #b8b2a6|dagger #2a2c30|crown #d8262c|forehead #f2b82e
whitewoodpecker|Pica-pau-branco/White woodpecker|side #f6f5f1|dagger #3a3b40|spectacles #f2c82e
campoflicker|Pica-pau-do-campo/Campo flicker|side #c8b48a|dagger #2a2c30|cap #1d1e21|cheek #f2c42e
sapsucker|Yellow-bellied sapsucker|side #f0ead8|dagger #3a3b40|cap #d8262c|stripe #1d1e21
wryneck|Eurasian wryneck|side #a89878|short #6a5a44|streaks #4a3e2e
crestedbarbet|Crested barbet|round #f2d02e|thick #c8c8a0|crest:tuft #26272b|spots #d8302a
coppersmithbarbet|Coppersmith barbet|squat #4a9a4a|thick #26272b|cap #d8262c|spectacles #f2d85a
storkbilledkingfisher|Stork-billed kingfisher|side #e8b46a|dagger #d8302a|cap #8a7a64
ringedkingfisher|Martim-pescador-grande/Ringed kingfisher|side #6a8aa8|dagger #4a4c52|crest:swept #5a7a98|breast #b85a34
orientaldwarfkingfisher|Oriental dwarf kingfisher|sidesmall #f0a03a|dagger #e8402e|cap #a848b8|ear #2a3ac8
whitefrontedbeeeater|White-fronted bee-eater|side #4aa05a|curve #1d1e21|stripe #1d1e21|throat #d8262c
rainbowbeeeater|Rainbow bee-eater|side #6ac06a|curve #1d1e21|cap #e89a3a|stripe #1d1e21
swallowtailedbeeeater|Swallow-tailed bee-eater|side #6ab83a|curve #1d1e21|stripe #1d1e21|throat #f2c82e
europeanroller|European roller|round #5ac0d8|thick #3a3b40|belly #4aa8c8|brow #f0ead8
indianroller|Indian roller|round #b08a7a|thick #3a3b40|cap #3ab0d0|streaks #f0ead8
wreathedhornbill|Wreathed hornbill|side #1d1e21|big #ece0b8|hood #a86a3a|throat #f2d02e
yellowbilledhornbill|Southern yellow-billed hornbill|side #ecebe4|big #f2c02e|cap #3a3b40|throat #d84a4a
trumpeterhornbill|Trumpeter hornbill|side #1f2024|big #4a4c50|casque #5a5c60|eyering #d87a8a
redbilledhornbill|Red-billed hornbill|side #ecebe4|big #d8402e|cap #4a4840
helmetedhornbill|Helmeted hornbill|side #5a4a3e|big #f2c02e|casque #d8402e|throat #c8303a
hyacinthvisorbearer|Hyacinth visorbearer|sidesmall #3aa06a|needle #1d1e21|throat #4a3ad0|collar #f4f3ee
blackcrownedcrane|Black crowned crane|side #2f3238|short #1d1e21|crest:spray #e8c040|cheek #e88a9a
demoisellecrane|Demoiselle crane|side #6a727c|short #a8a878|ear #f6f5f1|crown #c8ccd0
saruscrane|Sarus crane|side #c8ccd0|dagger #8a9080|hood #d8303a|crown #b8c4a8
bluecrane|Blue crane|side #8aa4bc|short #c89a8a|cap #ecf0f2
wattledcrane|Wattled crane|side #f4f3ee|dagger #a86a4a|cap #5a5e64|wattle #f4f3ee
goliathheron|Goliath heron|side #8a909a|dagger #3a3b40|hood #a8522e|throat #f4f3ee
purpleheron|Purple heron|side #a8603a|dagger #c8a04a|cap #1d1e21|streaks #1d1e21
tricoloredheron|Tricoloured heron|side #5a6c94|dagger #6a90b0|throat #f0e4d8|belly #f4f3ee
cappedheron|Garça-real/Capped heron|side #f2e8c8|dagger #6a7a98|cap #1d1e21|forehead #4a9ae0
littleegret|Little egret|side #f8f7f4|dagger #1d1e21|crest:swept #e8e6e0
boatbilledheron|Arapapá/Boat-billed heron|sidesmall #c8ccd0|big #3a3b40|cap #1d1e21|belly #a8623a
tigerheron|Socó-boi/Tiger heron|side #a85a2e|dagger #5a5a50|streaks #2a2420|throat #f0e4d0
saddlebilledstork|Saddle-billed stork|side #1d1e21|dagger #d8302a|forehead #f2c82e
woodstork|Cabeça-seca/Wood stork|side #f4f3ee|dagger #6a6050|hood #4a4844
paintedstork|Painted stork|side #f4f3ee|curve #f2b03a|face #f08a3a|patches #e88aa0
openbill|Asian openbill|side #c8ccce|dagger #8a8478|patches #26272b
eurasianspoonbill|Eurasian spoonbill|side #f6f5f1|spoon #26272b|crest:swept #f0e4b0|throat #f2c02e
bareyedibis|Green ibis|sidesmall #2a5a4a|curve #6a9a7a|crest:swept #2f6a54
chileanflamingo|Chilean flamingo|side #f2b4a4|sidehook #26272b|crown #f0c4b8
lesserflamingo|Lesser flamingo|side #f08aa4|sidehook #7a1e2e|belly #f4a8b8
dalmatianpelican|Dalmatian pelican|side #eeeeea|pouch #c8c4b0 #f08a2a|crest:mohawk #dcdcd6
pinkbackedpelican|Pink-backed pelican|side #dcd8d4|pouch #e8d8b8 #e8c89a|crest:swept #b8b4b0
redfootedbooby|Red-footed booby|side #f4efe2|dagger #8ab4d8|forehead #e89aa8
brownbooby|Atobá-pardo/Brown booby|side #5a4232|dagger #e8e0a8|belly #f4f3ee
anhinga|Biguatinga/Anhinga|sidesmall #1f2024|dagger #e8c03a|patches #dcdcd6
guanaycormorant|Guanay cormorant|side #1f2a34|dagger #c88a5a|breast #f4f3ee|spectacles #d8403a
greatcormorant|Great cormorant|side #1f2228|dagger #8a8c88|throat #f2d85a|cheek #f4f3ee
redfacedcormorant|Red-faced cormorant|side #1f2a3a|dagger #e8d890|face #e0402e
kingpenguin|King penguin|tall #1f2228|long #f08a3a|ear #f2a52a|bib #f6f5f1
chinstrappenguin|Chinstrap penguin|tall #1d1e21|tri #1d1e21|front #f6f5f1|tie #dcdcd6
macaronipenguin|Macaroni penguin|tall #1d1e21|thick #b8502a|crest:swept #f2b02e|bib #f6f5f1
humboldtpenguin|Humboldt penguin|tall #26272b|thick #3a3b40|brow #f6f5f1|forehead #f0a0a0
snarespenguin|Pokotiwha/Snares penguin|tall #1d1e21|thick #b8623a|brow #f2d02e|bib #f6f5f1
hornedpuffin|Horned puffin|tall #1d1e21|thick #f2c02e|face #f6f5f1|collar #1d1e21
rhinocerosauklet|Rhinoceros auklet|squat #4a4844|thick #e8883a|brow #f4f3ee|moustache #f4f3ee
crestedauklet|Crested auklet|squat #3a3c42|thick #f0702a|crest:plume #26272b|ear #f4f3ee
guillemot|Common guillemot|side #3a2e2a|dagger #1d1e21|belly #f6f5f1
blackguillemot|Black guillemot|side #1d1e21|short #1d1e21|patches #f6f5f1
littleauk|Little auk|squat #1d1e21|small #1d1e21|belly #f6f5f1
greatskua|Great skua|round #7a5c42|hook #2a2c30|streaks #c8a878
sabinesgull|Sabine's gull|round #f4f3ee|tri #2a2c30|hood #4a5058|collar #1d1e21
heermannsgull|Heermann's gull|round #8a8e94|thick #d8302a|hood #f4f3ee
laughinggull|Laughing gull|round #f4f3ee|thick #a82a2e|hood #2a2a2e|eyering #f4f3ee
royaltern|Trinta-réis-real/Royal tern|side #f6f5f1|dagger #f08a2a|crest:swept #1d1e21|cap #1d1e21
blackskimmer|Talha-mar/Black skimmer|side #1f2024|dagger #e8402e|breast #f6f5f1
fairytern|White tern|side #fafaf7|dagger #2a3a5a|eyering #1d1e21
stormpetrel|Wilson's storm petrel|sidesmall #3a3430|short #1d1e21|patches #f4f3ee
giantpetrel|Pāngurunguru/Giant petrel|side #8a8076|sidehook #d8c89a|streaks #5a5048
ruddyturnstone|Ruddy turnstone|squat #f4f3ee|small #1d1e21|breast #26272b|cap #c8743a
phalarope|Red-necked phalarope|sidesmall #5a626c|needle #1d1e21|collar #c8582e|throat #f4f3ee
ruff|Ruff|side #a88a6a|short #e8883a|breast #f4efe6|crest:tuft #5a4030
spoonbilledsandpiper|Spoon-billed sandpiper|sidesmall #c8703a|spoon #1d1e21|belly #f6f5f1
sanderling|Sanderling|sidesmall #dcdcd8|short #1d1e21|belly #f8f7f4
wrybill|Ngutu parore/Wrybill|sidesmall #a4a8ac|curve #1d1e21|breast #f6f5f1|collar #26272b
goldenplover|Pacific golden plover|squat #c8a44a|small #1d1e21|front #1d1e21|spots #f2d85a
maskedlapwing|Masked lapwing|round #b0a080|tri #f2d02e|cap #1d1e21|cheek #f2d02e
sungrebe|Picaparra/Sungrebe|side #7a6248|dagger #d8604a|stripe #1d1e21|throat #f4f3ee
limpkin|Carão/Limpkin|side #6a5442|dagger #c8a05a|spots #f4efe6
greatbustard|Great bustard|round #a8b0b4|tri #7a7c78|breast #b8703a|moustache #f4f3ee
houbara|Houbara bustard|round #d8c096|tri #4a463c|crest:tuft #f4f3ee|moustache #26272b
koribustard|Kori bustard|side #a8a294|dagger #c8bc94|crest:swept #26272b|streaks #6a665c
sandgrouse|Pin-tailed sandgrouse|squat #c8a44e|small #7a828a|collar #b0582a|throat #1d1e21
satyrtragopan|Satyr tragopan|round #d8302a|tri #2a2c30|hood #1f2024|throat #2a6ad0|spots #f6f5f1
ladyamherst|Lady Amherst's pheasant|round #ecebe4|tri #a8b4b0|cap #1f5a4a|breast #1f7a6a
vulturineguineafowl|Vulturine guineafowl|tall #6a8aa0|hook #c8ccb8|crown #8a4a2a|belly #2a5ae0
greatcurassow|Great curassow|round #1f2024|thick #3a3b40|crest:mohawk #2a2c30|forehead #f2c82e
hornedguan|Horned guan|round #1d1e21|thick #f2d85a|crest:helmet #d8302a|breast #f4f3ee
wattledcurassow|Mutum/Wattled curassow|round #1d1e21|thick #26272b|crest:mohawk #2a2c30|wattle #e8402e
sagegrouse|Sage grouse|round #7a6a58|tri #26272b|bib #f6f5f1|brow #e8c03a
prairiechicken|Greater prairie chicken|squat #a8845c|tri #4a463c|crest:horns #5a4230|patches #f0903a
rockptarmigan|Rock ptarmigan|squat #f8f7f4|small #1d1e21|brow #e0402e|stripe #1d1e21
greypartridge|Grey partridge|squat #a8a294|small #8a9490|face #d88a4a
montezumaquail|Montezuma quail|squat #7a5a3e|small #3a3b40|front #f4f3ee|moustache #1d1e21
nicobarpigeon|Nicobar pigeon|round #2f8a6a|tri #26272b|hood #4a5a6a|streaks #d88a3a
fruitdove|Rose-crowned fruit dove|round #8ab84a|small #8aa06a|cap #e0508a|belly #f2a03a
jambufruitdove|Jambu fruit dove|round #3f8a4a|small #f0b03a|hood #c8264a|breast #f6f0ea
bleedingheart|Luzon bleeding-heart|round #7a8a98|small #26272b|breast #f6f5f1|tie #d8262c
diamonddove|Diamond dove|round #a8b0b8|small #4a4c52|eyering #f0602a|spots #f6f5f1
topknotpigeon|Topknot pigeon|round #a4acb4|tri #d8604a|crest:mohawk #c8602e
emeraldcuckoo|African emerald cuckoo|round #1fae5a|small #4a8a9a|belly #f2d82e
pheasantcoucal|Pheasant coucal|round #26272b|hook #1d1e21|streaks #d8b478|spectacles #d8302a
smoothbilledani|Anu-preto/Smooth-billed ani|round #1f2026|bighook #2f3238|streaks #3a4a68
speckledmousebird|Speckled mousebird|round #9a8468|cone #3a3b40|crest:peak #8a7258
wallcreeper|Wallcreeper|sidesmall #9aa0a8|curve #1d1e21|patches #c8263a|throat #26272b
treecreeper|Eurasian treecreeper|sidesmall #8a6a48|curve #5a4a3c|breast #f6f5f1|brow #f4f3ee
hornedlark|Horned lark|round #c8a078|tri #4a4c52|crest:horns #1d1e21|face #f2d85a
firecrest|Common firecrest|squat #8aa04a|small #1d1e21|crown #f0702a|brow #f6f5f1
crestedtit|European crested tit|squat #b8a48a|small #1d1e21|crest:peak #4a4844|throat #1d1e21
azuretit|Azure tit|squat #f4f8fa|small #2a3a5a|stripe #2a4a7a|crown #a8d0e8
flamerobin|Flame robin|squat #4a4c52|small #1d1e21|breast #f0582a|forehead #f6f5f1
pinkrobin|Pink robin|squat #2a2628|small #1d1e21|breast #e0508a
splendidfairywren|Splendid fairywren|squat #1a3ae0|small #1d1e21|cheek #5ac0f0|stripe #1d1e21
variegatedfairywren|Variegated fairywren|squat #3a6ae0|small #1d1e21|throat #1d1e21|patches #b85a2e
regenthoneyeater|Regent honeyeater|round #1d1e21|tri #1d1e21|spots #f2d02e|spectacles #e8a88a
easternspinebill|Eastern spinebill|sidesmall #6a7480|curve #1d1e21|breast #f4f3ee|tie #b85a34
lyrebird|Superb lyrebird|round #7a5c44|tri #2a2c30|throat #a8582e|spectacles #4a5a78
riflebird|Victoria's riflebird|sidesmall #1a1c24|curve #1d1e21|throat #2ac0c8|crown #3a5ac8
kingbirdofparadise|King bird-of-paradise|round #d8261e|thick #f2d060|belly #f8f7f4|collar #1f7a4a
sicklebill|Black sicklebill|sidesmall #26282e|curve #1d1e21|ear #3a9ad8|belly #5a4a44
ribbontail|Ribbon-tailed astrapia|round #1f2a26|tri #1d1e21|hood #1fae6a|collar #c84a2a
bluewingedpitta|Blue-winged pitta|squat #f0b468|thick #26272b|stripe #1d1e21|patches #2a5ae0
gurneyspitta|Gurney's pitta|squat #f2d02e|thick #1d1e21|cap #2a6ae0|mask #1d1e21
broadbill|Green broadbill|round #2fc04a|small #3a3b40|ear #1d1e21
longtailedbroadbill|Long-tailed broadbill|round #2fb04a|hook #c8d84a|cap #1d1e21|face #f2e04a
paradiseflycatcher|Asian paradise flycatcher|round #f4f3ee|tri #3a6ab8|crest:peak #1f2a4a|hood #1f2a4a
verditerflycatcher|Verditer flycatcher|round #4ac0c8|small #1d1e21|forehead #1d1e21
rubythroat|Siberian rubythroat|round #8a7254|tri #2a2c30|throat #e0262e|brow #f6f5f1
fairybluebird|Asian fairy-bluebird|round #1f2030|tri #1d1e21|cap #2a5af0|spectacles #d8303a
leafbird|Golden-fronted leafbird|round #5ac03a|tri #1d1e21|forehead #f0a02a|throat #2a3ae0
silverearedmesia|Silver-eared mesia|round #e8a03a|tri #f2c03a|cap #1d1e21|ear #dcdcd8
azurewingedmagpie|Azure-winged magpie|round #d8ccc4|tri #1d1e21|cap #1d1e21|patches #6ab0e0
plushcrestedjay|Gralha-picaça/Plush-crested jay|round #f2e8c0|tri #1d1e21|hood #1d1e21|brow #2a6ae0
azurejay|Gralha-azul/Azure jay|round #1f6ad8|tri #1d1e21|hood #1d1e21
greenjay|Green jay|round #6ac04a|tri #1d1e21|cap #2a5ae0|throat #1d1e21
clarksnutcracker|Clark's nutcracker|side #b8bcc0|dagger #1d1e21|patches #1d1e21
chough|Red-billed chough|sidesmall #1a1b20|curve #e0302a|crown #2a2c34
rosystarling|Rosy starling|round #f0a8a8|tri #e8a078|hood #1f1f28|crest:swept #1f1f28
balimyna|Bali myna|round #f8f7f4|tri #a8a070|crest:swept #f0efea|mask #2a7ae0
oxpecker|Red-billed oxpecker|round #8a7058|thick #e0302a|spectacles #f2d02e|belly #e0c890
paradisewhydah|Long-tailed paradise whydah|round #1d1e21|cone #1d1e21|breast #c8622e|belly #f0d8a0
gonolek|Crimson-breasted shrike|round #1d1e21|tri #1d1e21|front #e0262e
bokmakierie|Bokmakierie|round #a8a86a|tri #1d1e21|breast #f2d82e|collar #1d1e21
violetbackedstarling|Violet-backed starling|round #7a2ab8|tri #1d1e21|belly #f8f7f4
goldenbreastedstarling|Golden-breasted starling|round #2a6ac8|tri #1d1e21|hood #1f9a7a|breast #f2b82e
cutthroatfinch|Cut-throat finch|squat #d0b490|cone #b8b0a8|spots #6a5038|collar #d8262c
cordonbleu|Red-cheeked cordon-bleu|squat #6ab8e0|cone #c88a94|ear #c8203a
crossbill|Red crossbill|round #c83a2a|hook #5a5450|patches #5a4238
pinegrosbeak|Pine grosbeak|round #d85a68|cone #3a3b40|patches #6a7078
rosefinch|Common rosefinch|round #d03a44|cone #7a6a5a|belly #f0e4e0
lazulibunting|Lazuli bunting|round #3aa8e0|cone #6a7480|breast #e0904a|belly #f6f5f1
bluegrosbeak|Blue grosbeak|round #2a4ac0|cone #a8acb0|patches #a85a2a
pyrrhuloxia|Pyrrhuloxia|round #a8a4a0|cone #f2c85a|crest:peak #c8283a|face #c8283a
bobolink|Bobolink|round #1d1e21|cone #2a2c30|crown #f0d890
yellowheadedblackbird|Yellow-headed blackbird|round #1d1e21|cone #26272b|hood #f2c02e
oropendola|Japu/Crested oropendola|side #2a221e|dagger #ece8c0|spectacles #4aa8e8
hoodedwarbler|Hooded warbler|round #f2d02e|small #1d1e21|hood #1d1e21|face #f2d02e
paintedredstart|Painted redstart|squat #1d1e21|small #1d1e21|belly #e0262e|patches #f6f5f1
prothonotarywarbler|Prothonotary warbler|round #f4b81e|tri #1d1e21|patches #7a90a4
cactuswren|Cactus wren|side #a87c54|short #5a4a3c|brow #f6f5f1|spots #26272b
verdin|Verdin|squat #a8aaa8|small #26272b|hood #f0d03a|patches #a8502a
phainopepla|Phainopepla|round #1d1f2a|small #1d1e21|crest:peak #1d1f2a|spectacles #d8262c
`;

/** Parse the table into { id, label, aliases, spec } for bird-composer.js. */
export const COMPOSED_BIRDS = SPECIES.trim().split('\n').map(line => {
  const [id, names, head, beak, ...rest] = line.split('|');
  const [label, ...aliases] = names.split('/');
  const [shape, body] = head.split(' ');
  const spec = { shape, body, beak: beak.split(' '), marks: [] };
  for (const token of rest) {
    const [kind, ...values] = token.split(' ');
    if (kind.startsWith('crest:')) spec.crest = [kind.slice(6), values[0]];
    else if (kind === 'tail') spec.tail = values[0];
    else if (kind === 'eye') spec.eye = values[0].split('/').map(Number);
    else spec.marks.push([kind, values[0]]);
  }
  return { id, label, aliases, spec };
});
