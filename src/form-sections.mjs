import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';

const xd = 'http://schemas.microsoft.com/office/infopath/2003';
const xsl = 'http://www.w3.org/1999/XSL/Transform';
const clean = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const elements = node => Array.from(node.childNodes).filter(child => child.nodeType === 1);
const binding = node => node.getAttributeNS(xd, 'binding') || node.getAttributeNS(xd, 'boundProp');
const tag = node => node.localName?.toLowerCase();
const span = (cell, name) => Number(cell.getAttribute(name) || cell.getAttribute(name.toLowerCase())) || 1;

function labelText(node) {
  if (node.nodeType === 3 || node.nodeType === 4) return node.nodeValue;
  if (node.nodeType !== 1 || node.namespaceURI === xsl || binding(node) ||
      ['button', 'input', 'select', 'textarea', 'table'].includes(tag(node))) return '';
  return Array.from(node.childNodes).map(labelText).join('');
}

function displayedTitle(node) {
  const direct = Array.from(node.childNodes).filter(child => clean(labelText(child)));
  const container = direct.length === 1 && direct[0].nodeType === 1 &&
    ['font', 'strong', 'span', 'div', 'b'].includes(tag(direct[0])) &&
    Array.from(direct[0].childNodes).some(child => child.nodeType === 1) &&
    !Array.from(direct[0].getElementsByTagName('*')).some(child => binding(child) ||
      ['table', 'button', 'input', 'select', 'textarea'].includes(tag(child))) &&
    Array.from(direct[0].childNodes).some(child =>
      child.nodeType === 1 && ['font', 'strong', 'span', 'div', 'b'].includes(tag(child)));
  if (container) return displayedTitle(direct[0]);
  // Legacy templates put the translated subtitle in a separate font/div.
  // Keep the original Chinese display label when those two blocks are explicit.
  const parts = Array.from(node.childNodes).filter(child => clean(labelText(child)));
  const translation = /^(?:[A-Za-z]+[ -])+[A-Za-z]+|^[A-Za-z]+$/;
  if (parts.length > 1 && /\p{Script=Han}/u.test(labelText(parts[0]))) {
    const subtitle = parts.findIndex((child, index) => index > 0 && child.nodeType === 1 &&
      translation.test(clean(labelText(child))) && !/\p{Script=Han}/u.test(labelText(child)));
    if (subtitle > 0) return clean(parts.slice(0, subtitle).map(labelText).join(''));
  }
  if (parts.length === 1 && parts[0].nodeType === 1) return displayedTitle(parts[0]);
  return clean(labelText(node));
}

function tableHeading(cell, cells, tableWidth) {
  const style = cell.getAttribute('style') || '';
  const descendants = Array.from(cell.getElementsByTagName('*'));
  if (descendants.some(node => ['table', 'button', 'input', 'select', 'textarea'].includes(tag(node)))) return '';
  const title = displayedTitle(cell);
  if (!title || title.length > 100 || /^(?:[❤\s]*温馨提示|提示)\s*[:：]|\d[、.．].*[；;]/u.test(title)) return '';
  const styled = /background(?:-color)?\s*:\s*(?!#(?:fff(?:fff)?|ffffff)\b)[^;]+/i.test(style);
  const large = descendants.some(node => tag(node) === 'font' && Number(node.getAttribute('size')) >= 4);
  const nestedField = descendants.some(node => binding(node));
  if (cells.length === 1 && span(cell, 'colSpan') > 1 && span(cell, 'colSpan') >= tableWidth &&
      (styled || large || tag(cell) === 'th') && (!nestedField ||
        /(?:审核意见|团组成员（包括团长）)/u.test(title))) return title;
  // A shaded left-hand label spanning several rows heads those rows only.
  if (cells[0] === cell && span(cell, 'colSpan') === 1 && span(cell, 'rowSpan') > 1 && styled) return title;
  return '';
}

function tableRows(table) {
  return elements(table).flatMap(node => tag(node) === 'tr' ? [node] :
    ['thead', 'tbody', 'tfoot'].includes(tag(node)) ? elements(node).filter(row => tag(row) === 'tr') : []);
}

export function extractFormSections(xml, viewId, panel) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return [];
  let doc;
  try { doc = new DOMParser().parseFromString(xml, 'application/xml'); }
  catch { return []; }
  const bindings = [];
  let sectionOrder = 0;
  let fieldOrder = 0;
  const source = `views/${viewId}/source/${panel}`;
  const section = (title, node) => ({
    formSectionTitle: title, sectionOrder: ++sectionOrder, sectionId: `${viewId}/${panel}#${sectionOrder}`,
    sectionEvidence: `${source}:${node.lineNumber ?? '?'}`,
  });
  function walkList(nodes, inherited) {
    let active = inherited;
    for (const node of nodes) {
      const heading = /^(?:h[1-6]|legend)$/u.test(tag(node)) || node.getAttribute('role') === 'heading';
      const title = heading && displayedTitle(node);
      if (title) active = section(title, node);
      walk(node, active);
    }
  }
  function walkTable(table, inherited) {
    const rows = tableRows(table);
    let active = inherited;
    let subSection;
    let remaining = 0;
    const cellsByRow = rows.map(row => elements(row).filter(cell => ['th', 'td'].includes(tag(cell))));
    const declaredWidth = elements(table).filter(node => tag(node) === 'colgroup')
      .reduce((sum, group) => sum + elements(group).filter(node => tag(node) === 'col').reduce((width, col) => width + span(col, 'span'), 0), 0);
    const width = declaredWidth || Math.max(1, ...cellsByRow.map(cells => cells.reduce((sum, cell) => sum + span(cell, 'colSpan'), 0)));
    for (const cells of cellsByRow) {
      const first = cells[0];
      const title = first && tableHeading(first, cells, width);
      if (title && cells.length === 1 && span(first, 'colSpan') > 1) {
        active = section(title, first);
        remaining = 0;
      } else if (title && remaining === 0) {
        subSection = section(title, first);
        remaining = span(first, 'rowSpan');
      }
      walkList(cells, remaining > 0 ? subSection : active);
      if (remaining > 0) remaining--;
    }
  }
  function walk(node, active) {
    const fieldId = binding(node)?.split('/').at(-1).split(':').at(-1);
    if (/^[\w.-]{1,128}$/u.test(fieldId ?? '')) {
      bindings.push({ fieldId, controlId: node.getAttribute('id') || node.getAttributeNS(xd, 'CtrlId') || '',
        fieldOrder: ++fieldOrder, viewId, panel, source, ...active });
    }
    if (tag(node) === 'table' && tableRows(node).length) walkTable(node, active);
    else walkList(elements(node), active);
  }
  walk(doc.documentElement, null);
  return bindings;
}

export async function readFormSections(directory, views = []) {
  const result = await Promise.all(views.flatMap(view => {
    if (!/^[\w-]+$/u.test(view.id ?? '')) return [];
    return (view.packageViews ?? []).map(async (panel, panelOrder) => {
      if (!/^[^\\/:]+\.xsl$/iu.test(panel.file ?? '')) return [];
      try {
        const xml = await readFile(join(directory, 'views', view.id, 'source', panel.file), 'utf8');
        return extractFormSections(xml, view.id, panel.file).map(item => ({ ...item, panelOrder }));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return [];
      }
    });
  }));
  return result.flat();
}
