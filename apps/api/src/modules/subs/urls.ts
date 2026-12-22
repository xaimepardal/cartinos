export const productUrl = (id: number) => `/product?id=${id}`;
export const vpnUrl = (productId: number) => `${productUrl(productId)}#vpn`;
