// Node-level actions triggered from the UI. Read-only for now: only navigation.
// Cleanup actions (unbind variable, clearExplicitVariableModeForCollection) belong
// here later, each as its own exported function routed from code.ts.

function pageOf(node: BaseNode): PageNode | null {
  for (let n: BaseNode | null = node; n; n = n.parent) {
    if (n.type === 'PAGE') return n as PageNode;
  }
  return null;
}

export async function focusNode(nodeId: string): Promise<void> {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    figma.notify('노드를 찾을 수 없습니다. 다시 스캔해 주세요.', { error: true });
    return;
  }
  const page = pageOf(node);
  if (page && page !== figma.currentPage) await figma.setCurrentPageAsync(page);
  if (node.type === 'PAGE' || node.type === 'DOCUMENT') return;

  const scene = node as SceneNode;
  figma.currentPage.selection = [scene];
  figma.viewport.scrollAndZoomIntoView([scene]);
  if (!scene.visible) figma.notify(`"${scene.name}" 레이어는 숨김 상태입니다.`);
}
