import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

const markdownParser = unified().use(remarkParse).use(remarkGfm);

function run(text) {
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<Run xml:space="preserve">${escaped}</Run>`;
}

function renderChildren(node) {
  return node.children.map(renderNode).join('');
}

function renderTable(table) {
  const columns = table.children[0].children.map(() => '<TableColumn Width="*" />').join('');
  const rows = table.children.map((row, index) => {
    const weight = index === 0 ? ' FontWeight="SemiBold"' : '';
    const cells = row.children.map(cell =>
      '<TableCell Padding="6" BorderThickness="0,0,0,1" BorderBrush="{DynamicResource Line}">' +
      `<Paragraph Margin="0"${weight}>${renderChildren(cell)}</Paragraph></TableCell>`);
    return `<TableRow>${cells.join('')}</TableRow>`;
  });
  return '<Table Margin="0,0,0,12" CellSpacing="0">' +
    `<Table.Columns>${columns}</Table.Columns><TableRowGroup>${rows.join('')}</TableRowGroup></Table>`;
}

function renderNode(node) {
  switch (node.type) {
    case 'heading': {
      const size = node.depth === 1 ? 24 : node.depth === 2 ? 18 : 15;
      const margin = node.depth === 1 ? '0,0,0,12' : '0,12,0,6';
      return `<Paragraph FontSize="${size}" FontWeight="SemiBold" Margin="${margin}">${renderChildren(node)}</Paragraph>`;
    }
    case 'paragraph':
      return `<Paragraph Margin="0,0,0,10">${renderChildren(node)}</Paragraph>`;
    case 'text':
      return run(node.value.replaceAll('\n', ' '));
    case 'break':
      return '<LineBreak />';
    case 'strong':
      return `<Bold>${renderChildren(node)}</Bold>`;
    case 'emphasis':
      return `<Italic>${renderChildren(node)}</Italic>`;
    case 'link':
      return renderChildren(node);
    case 'list': {
      const marker = node.ordered ? `MarkerStyle="Decimal" StartIndex="${node.start}"` : 'MarkerStyle="Disc"';
      return `<List ${marker} Margin="20,0,0,8">${renderChildren(node)}</List>`;
    }
    case 'listItem':
      return `<ListItem>${renderChildren(node)}</ListItem>`;
    case 'table':
      return renderTable(node);
    case 'thematicBreak':
      return '<Paragraph FontSize="1" Margin="0,8,0,12" BorderThickness="0,0,0,1" BorderBrush="{DynamicResource Line}" />';
    default:
      throw new Error(`Unsupported Markdown in installer legal document: ${node.type}`);
  }
}

export function renderLegalDocument(markdown) {
  return '<FlowDocument xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" ' +
    `FontSize="14" PagePadding="14" TextAlignment="Left">${renderChildren(markdownParser.parse(markdown))}</FlowDocument>`;
}
