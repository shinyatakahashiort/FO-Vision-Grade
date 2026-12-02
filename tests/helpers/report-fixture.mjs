import {DISCLAIMER_SUMMARY,DISCLAIMER_OCR,DISCLAIMER_LIABILITY} from '../../dist/disclaimer.js';
export const reportFixture={
  title:'FO 視覚障害 等級チェック',createdAt:'2026/11/27 10:15（日本時間）',method:'エスターマン＋10-2',
  inputs:[
    {label:'矯正視力',value:'右 0.07 ／ 左 0.04'},
    {label:'エスターマン視認点数',value:'70点 ／ 120点'},
    {label:'10-2（26 dB以上）',value:'右 21点 ／ 左 18点（各68点）'},
    {label:'両眼中心視野視認点数',value:'20点'},
    {label:'中心視野の計算',value:'（3 × 21 ＋ 18）÷ 4 ＝ 20.25 → 四捨五入 20点'}
  ],
  handbook:{title:'身体障害者手帳',acuity:{grade:'3級',detail:'良い方の矯正視力が0.07です。'},field:{grade:'2級',detail:'両眼開放視認点数が70点以下、両眼中心視野視認点数が20点以下です。'},combined:{grade:'1級',detail:'視力障害と視野障害の指数を合算した参考等級です。'},calculation:['視力 指数7 ＋ 視野 指数11 ＝ 合計指数18'],reasons:[]},
  pension:{title:'障害年金',acuity:{grade:'2級相当',detail:'併合判定参考表：2号'},field:{grade:'1級相当',detail:'併合判定参考表：1号'},combined:{grade:'1級相当',detail:'視力と視野を年金の併合判定参考表・併合認定表で照合した結果です。'},calculation:[],reasons:[],basic:'1級相当',employee:'1級相当',allowance:'',healing:'未確認'},
  notes:['基準確認日：2026年11月27日。',DISCLAIMER_SUMMARY,DISCLAIMER_OCR,'年金の初診日・加入制度・納付要件・認定日、他の障害・前発障害は計算対象外です。',DISCLAIMER_LIABILITY],
  sources:[{label:'厚生労働省｜身体障害認定基準',url:'https://www.mhlw.go.jp/content/000615256.pdf'},{label:'日本年金機構｜眼の障害・併合等認定基準',url:'https://www.nenkin.go.jp/service/jukyu/seido/shougainenkin/ninteikijun/20140604.html'}],
  plainText:'同一時点のプレーンテキスト記録'
};
