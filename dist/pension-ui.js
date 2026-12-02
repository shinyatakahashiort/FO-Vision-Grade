import {evaluatePensionAuto,evaluatePensionGP,evaluatePensionAcuity,evaluatePensionCombined} from './pension-calc.js?v=19';

const $=id=>document.getElementById(id);
const gradeText=grade=>grade==='allowance'?'障害手当金相当':grade===null?'数値基準に該当なし':`${grade}級相当`;
const referenceText=number=>number===null?'該当番号なし':`${number}号`;
export const healingLabel=value=>({unknown:'未確認',healed:'治癒・症状固定',unhealed:'未治癒（症状固定していない）'})[value]??'未確認';

export function pensionResultLabel(result){
  if(result.status==='complete')return gradeText(result.grade);
  if(result.status==='empty')return '未入力';
  if(result.status==='invalid')return '入力を確認';
  if(result.details.requiresClinicalReview)return '医師による確認が必要';
  if(result.details.measurementStatus==='complete'&&result.details.needsHealingStatus)return '治癒状態を確認';
  return '判定保留';
}

function benefitLabels(result){
  const blank=pensionResultLabel(result);
  if(result.status!=='complete')return {
    basic:result.status==='partial'&&result.details.measurementStatus==='complete'&&result.details.needsHealingStatus&&!result.details.requiresClinicalReview?'1・2級の範囲外':blank,
    employee:blank,
    allowance:result.details.needsHealingStatus?'治癒・症状固定の確認が必要':blank,
    showAllowance:result.status==='partial'&&result.possibleGrades.includes('allowance'),
  };
  const grade=result.grade;
  return {
    basic:grade===1||grade===2?gradeText(grade):'1・2級の範囲外',
    employee:typeof grade==='number'?gradeText(grade):'1〜3級の範囲外',
    allowance:grade==='allowance'?'障害程度の基準に該当':'—',
    showAllowance:grade==='allowance',
  };
}

export function updatePension({a,g,v,fieldMethod}){
  const options={healingStatus:$('pension-healing').value};
  const gpExtras={centralFiveDegreeEquivalent:$('pension-gp-five').value===''?null:$('pension-gp-five').value==='yes',requiresClinicalReview:$('pension-gp-clinical').checked};
  const acuity=evaluatePensionAcuity(v,options);
  const field=fieldMethod==='gp'?evaluatePensionGP({...g,...gpExtras},options):evaluatePensionAuto(a,options);
  const combined=evaluatePensionCombined(acuity,field,options);
  const benefits=benefitLabels(combined);
  const grade=$('pension-grade');
  grade.className='pension-grade';
  if(combined.status==='complete'&&typeof combined.grade==='number'){
    const suffix=document.createElement('small');suffix.textContent='級相当';
    grade.replaceChildren(document.createTextNode(String(combined.grade)),suffix);
  }else{
    grade.textContent=combined.status==='empty'?'—':pensionResultLabel(combined);
    if(combined.status!=='empty')grade.classList.add('text-grade');
  }
  $('pension-reason').textContent=combined.status==='invalid'?combined.errors.join(' '):combined.reason;
  const candidate=$('pension-candidates');
  candidate.hidden=combined.status!=='partial'||combined.possibleGrades.length<2;
  candidate.textContent=candidate.hidden?'':`確認前の候補：${combined.possibleGrades.map(gradeText).join(' ／ ')}`;
  $('pension-basic').textContent=benefits.basic;
  $('pension-employee').textContent=benefits.employee;
  $('pension-allowance').textContent=benefits.allowance;
  $('pension-allowance-row').hidden=!benefits.showAllowance;
  const detail=result=>`${pensionResultLabel(result)}${result.details.measurementStatus==='complete'?`（参考表 ${referenceText(result.details.referenceNumber)}）`:''}。${result.status==='invalid'?result.errors.join(' '):result.reason}`;
  $('pension-acuity-detail').textContent=`視力：${detail(acuity)}`;
  $('pension-field-detail').textContent=`視野：${detail(field)}`;
  $('pension-combination-detail').textContent=combined.reason;
  const gpPrompt=$('pension-gp-prompt');
  gpPrompt.hidden=fieldMethod!=='gp'||(gpExtras.centralFiveDegreeEquivalent!==null&&!gpExtras.requiresClinicalReview)||field.status==='complete';
  gpPrompt.textContent=gpExtras.requiresClinicalReview?'GPの総合認定が必要と選択されています。Ⅴ／4を含む所見を医師が確認して判断します。':'GPの「年金用確認」で5°面積条件の有無を選んでください。通常の数値条件だけでは年金2級の可能性を除外できない場合があります。';
  return {options,gpExtras,acuity,field,combined,benefits};
}

export function pensionReportLines(pension){
  const {acuity,field,combined,benefits,options,gpExtras}=pension;
  const lines=['【障害年金】',`視力障害：${pensionResultLabel(acuity)}`,`視野障害：${pensionResultLabel(field)}`,`併合後の参考等級：${pensionResultLabel(combined)}`,combined.reason,`障害基礎年金：${benefits.basic}`,`障害厚生年金：${benefits.employee}`];
  if(benefits.showAllowance)lines.push(`障害手当金（一時金）：${benefits.allowance}`);
  lines.push(`治癒・症状固定：${healingLabel(options.healingStatus)}`);
  if(field.details.method==='gp')lines.push(`GPの5°面積条件：${gpExtras.centralFiveDegreeEquivalent===null?'未確認':gpExtras.centralFiveDegreeEquivalent?'該当する':'該当しない'}`,`Ⅴ／4を含む総合認定：${gpExtras.requiresClinicalReview?'必要':'必要との指定なし'}`);
  if(combined.status==='partial')lines.push(`確認前の候補：${combined.possibleGrades.map(gradeText).join(' ／ ')}`);
  if([acuity.details.rightValue,acuity.details.leftValue].includes(0.15))lines.push('年金は視力0.15の原値を使用（手帳の0.1換算は適用しない）。');
  lines.push('初診日・加入制度・保険料納付・認定日・他障害・前発障害は計算対象外。受給可否や金額の判定ではありません。');
  return lines;
}
