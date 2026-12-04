/**
 * The product the admin tabs work on (G2). With more than one product, a picker in
 * the page header chooses it for every tab (content, course, personas, certificates,
 * products); the choice is remembered in this browser.
 */
import { createContext, useContext, useMemo, useState } from 'react';
import { Select, Space, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import api from '../../services/api.js';

const STORAGE_KEY = 'sc-admin-product';
const AdminProductContext = createContext(null);

export function useAdminProducts() {
  return useQuery({
    queryKey: ['admin-products'],
    queryFn: () => api.get('/admin/products').then((r) => r.data.products),
  });
}

export function AdminProductProvider({ children }) {
  const { data: products, isLoading } = useAdminProducts();
  const [chosen, setChosen] = useState(() => localStorage.getItem(STORAGE_KEY));
  const value = useMemo(() => {
    const product = products?.find((p) => p.id === chosen) || products?.[0] || null;
    return {
      products: products || [],
      isLoading,
      product,
      productId: product?.id || null,
      setProductId: (id) => {
        setChosen(id);
        if (id) localStorage.setItem(STORAGE_KEY, id);
      },
    };
  }, [products, isLoading, chosen]);
  return <AdminProductContext.Provider value={value}>{children}</AdminProductContext.Provider>;
}

/** { products, product, productId, setProductId, isLoading } */
export function useAdminProduct() {
  const ctx = useContext(AdminProductContext);
  if (!ctx) throw new Error('useAdminProduct needs <AdminProductProvider>');
  return ctx;
}

/** Shown only when there is a choice to make. */
export function ProductPicker() {
  const { products, productId, setProductId } = useAdminProduct();
  if (products.length < 2) return null;
  return (
    <Space>
      <Typography.Text type="secondary">Product</Typography.Text>
      <Select
        size="large"
        value={productId}
        onChange={setProductId}
        style={{ minWidth: 220 }}
        options={products.map((p) => ({ value: p.id, label: p.name }))}
      />
    </Space>
  );
}
