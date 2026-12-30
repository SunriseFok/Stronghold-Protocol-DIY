// 12 月 2 日规程第三期下半：按角色身份注册，避免跨版本棋子编号冲突。
import kit0 from './ops/chess_char_6_04-skadi2.js';
import kit1 from './ops/chess_char_6_20-agoat2.js';
import kit2 from './ops/chess_char_5_15-thorn2.js';
import kit3 from './ops/op-headb2.js';
import kit4 from './ops/ver-bluep.js';
import kit5 from './ops/chess_char_4_26-bldsk.js';
import kit6 from './ops/op-cgbird.js';
import kit7 from './ops/op-amgoat.js';
import kit9 from './ops/op-helage.js';
import kit10 from './ops/ver-leto.js';
import kit11 from './ops/ver-glassb.js';
import kit12 from './ops/chess_char_1_13-podego.js';
import kit13 from './ops/op-thorns.js';
import kit14 from './ops/chess_char_5_10-lisa.js';
import kit15 from './ops/op-irene.js';
import kit16 from './ops/op-weedy.js';
import kit17 from './ops/ver-liesel.js';
import kit19 from './ops/chess_char_6_14-lumen.js';
import kit20 from './ops/op-ebnhlz.js';
import kit21 from './ops/ver-pianst.js';
import kit22 from './ops/ver-highmo.js';
import kit23 from './ops/op-vvana.js';
import kit24 from './ops/chess_char_6_19-blkkgt.js';
import kit25 from './ops/chess_char_2_06-papyrs.js';
import kit26 from './ops/chess_char_4_08-rosesa.js';
import kit27 from './ops/op-haruka.js';
import kit28 from './ops/chess_char_2_17-branch.js';
import kit29 from './ops/ver-taraxa.js';
import kit30 from './ops/ver-turdus.js';
import kit31 from './ops/op-veen.js';
import kit32 from './ops/ver-hbound.js';
import kit33 from './ops/op-tocka.js';
import kit34 from './ops/ver-alga.js';
import kit35 from './ops/op-oxi.js';
import kit36 from './ops/chess_char_4_24-billro.js';
import kit37 from './ops/chess_char_1_17-indigo.js';
import kit38 from './ops/ver-kaitou.js';
import kit39 from './ops/op-cqbw.js';
export const GUICHENG_KITS = Object.freeze({
  'char_1012_skadi2': Object.values(kit0)[0],
  'char_1016_agoat2': Object.values(kit1)[0],
  'char_1039_thorn2': Object.values(kit2)[0],
  'char_1051_headb2': Object.values(kit3)[0],
  'char_113_cqbw': Object.values(kit39)[0],
  'char_129_bluep': Object.values(kit4)[0],
  'char_171_bldsk': Object.values(kit5)[0],
  'char_179_cgbird': Object.values(kit6)[0],
  'char_180_amgoat': Object.values(kit7)[0],
  'char_188_helage': Object.values(kit9)[0],
  'char_194_leto': Object.values(kit10)[0],
  'char_195_glassb': Object.values(kit11)[0],
  'char_258_podego': Object.values(kit12)[0],
  'char_293_thorns': Object.values(kit13)[0],
  'char_358_lisa': Object.values(kit14)[0],
  'char_4009_irene': Object.values(kit15)[0],
  'char_400_weedy': Object.values(kit16)[0],
  'char_4031_liesel': Object.values(kit17)[0],
  'char_4042_lumen': Object.values(kit19)[0],
  'char_4046_ebnhlz': Object.values(kit20)[0],
  'char_4047_pianst': Object.values(kit21)[0],
  'char_4066_highmo': Object.values(kit22)[0],
  'char_4098_vvana': Object.values(kit23)[0],
  'char_4116_blkkgt': Object.values(kit24)[0],
  'char_4139_papyrs': Object.values(kit25)[0],
  'char_4163_rosesa': Object.values(kit26)[0],
  'char_4202_haruka': Object.values(kit27)[0],
  'char_4207_branch': Object.values(kit28)[0],
  'char_4222_taraxa': Object.values(kit29)[0],
  'char_4224_turdus': Object.values(kit30)[0],
  'char_4226_veen': Object.values(kit31)[0],
  'char_4232_hbound': Object.values(kit32)[0],
  'char_4244_tocka': Object.values(kit33)[0],
  'char_4245_alga': Object.values(kit34)[0],
  'char_4247_oxi': Object.values(kit35)[0],
  'char_426_billro': Object.values(kit36)[0],
  'char_469_indigo': Object.values(kit37)[0],
  'char_499_kaitou': Object.values(kit38)[0],
});

export const GUICHENG_KITS_BY_ID = Object.freeze({
  'chess_char_2_17_a': GUICHENG_KITS['char_4207_branch'],
  'chess_char_1_17_a': GUICHENG_KITS['char_469_indigo'],
  'chess_char_1_102_a': GUICHENG_KITS['char_194_leto'],
  'chess_char_2_101_a': GUICHENG_KITS['char_499_kaitou'],
  'chess_char_2_102_a': GUICHENG_KITS['char_129_bluep'],
  'chess_char_2_06_a': GUICHENG_KITS['char_4139_papyrs'],
  'chess_char_2_103_a': GUICHENG_KITS['char_4031_liesel'],
  'chess_char_1_13_a': GUICHENG_KITS['char_258_podego'],
  'chess_char_4_08_a': GUICHENG_KITS['char_4163_rosesa'],
  'chess_char_2_104_a': GUICHENG_KITS['char_195_glassb'],
  'chess_char_3_101_a': GUICHENG_KITS['char_4047_pianst'],
  'chess_char_4_24_a': GUICHENG_KITS['char_426_billro'],
  'chess_char_3_102_a': GUICHENG_KITS['char_4224_turdus'],
  'chess_char_3_103_a': GUICHENG_KITS['char_4066_highmo'],
  'chess_char_3_104_a': GUICHENG_KITS['char_4232_hbound'],
  'chess_char_3_105_a': GUICHENG_KITS['char_4222_taraxa'],
  'chess_char_3_106_a': GUICHENG_KITS['char_4245_alga'],
  'chess_char_4_101_a': GUICHENG_KITS['char_4046_ebnhlz'],
  'chess_char_4_102_a': GUICHENG_KITS['char_180_amgoat'],
  'chess_char_4_103_a': GUICHENG_KITS['char_188_helage'],
  'chess_char_4_104_a': GUICHENG_KITS['char_4226_veen'],
  'chess_char_4_105_a': GUICHENG_KITS['char_400_weedy'],
  'chess_char_6_14_a': GUICHENG_KITS['char_4042_lumen'],
  'chess_char_4_106_a': GUICHENG_KITS['char_179_cgbird'],
  'chess_char_4_107_a': GUICHENG_KITS['char_113_cqbw'],
  'chess_char_4_26_a': GUICHENG_KITS['char_171_bldsk'],
  'chess_char_6_20_a': GUICHENG_KITS['char_1016_agoat2'],
  'chess_char_5_101_a': GUICHENG_KITS['char_1051_headb2'],
  'chess_char_5_102_a': GUICHENG_KITS['char_4009_irene'],
  'chess_char_5_103_a': GUICHENG_KITS['char_293_thorns'],
  'chess_char_5_104_a': GUICHENG_KITS['char_4098_vvana'],
  'chess_char_5_10_a': GUICHENG_KITS['char_358_lisa'],
  'chess_char_5_105_a': GUICHENG_KITS['char_4244_tocka'],
  'chess_char_5_15_a': GUICHENG_KITS['char_1039_thorn2'],
  'chess_char_6_04_a': GUICHENG_KITS['char_1012_skadi2'],
  'chess_char_6_101_a': GUICHENG_KITS['char_4202_haruka'],
  'chess_char_6_19_a': GUICHENG_KITS['char_4116_blkkgt'],
  'chess_char_6_102_a': GUICHENG_KITS['char_4247_oxi'],
});
