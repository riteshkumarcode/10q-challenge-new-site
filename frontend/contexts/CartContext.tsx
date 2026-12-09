'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';
import { Coupon } from '@/types';
import { api } from '@/lib/api';
import { addCartLine, singleCourseCart } from './cartOperations';

export interface CartItem {
  courseId: number | string; // course id, or "TS:<paperId>" for a test series
  courseTitle: string;
  courseSlug: string;
  thumbnailUrl?: string;
  price: number;
  originalPrice: number;
  examTag: string;
  category?: string;
}

interface CartContextType {
  items: CartItem[];
  addItem: (item: CartItem) => void;
  addToCart: (item: CartItem) => void;
  /** Atomically makes the cart exactly [item] (single-course checkout hand-off). */
  enrollInCourse: (item: CartItem) => void;
  /** False until the saved cart has been read from localStorage after mount. */
  isHydrated: boolean;
  removeItem: (courseId: number | string) => void;
  removeFromCart: (courseId: number | string) => void;
  clearCart: () => void;
  isInCart: (courseId: number | string) => boolean;
  isItemInCart: (courseId: number | string) => boolean;
  appliedCoupon: Coupon | null;
  coupon: Coupon | null;
  couponCode: string;
  discount: number;
  discountAmount: number;
  couponMessage: string;
  applyCoupon: (code: string) => boolean;
  removeCoupon: () => void;
  subtotal: number;
  total: number;
  totalAmount: number;
  isCartOpen: boolean;
  setIsCartOpen: (open: boolean) => void;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

const CART_STORAGE_KEY = '10q_cart_items_fresh_v1';
const COUPON_STORAGE_KEY = '10q_cart_coupon_fresh_v1';

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [appliedCoupon, setAppliedCoupon] = useState<Coupon | null>(null);
  const [couponCode, setCouponCode] = useState('');
  const [discount, setDiscount] = useState(0);
  const [couponMessage, setCouponMessage] = useState('');
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    try {
      const savedItems = localStorage.getItem(CART_STORAGE_KEY);
      if (savedItems) setItems(JSON.parse(savedItems));
      const savedCoupon = localStorage.getItem(COUPON_STORAGE_KEY);
      if (savedCoupon) {
        const parsed = JSON.parse(savedCoupon);
        setAppliedCoupon(parsed.coupon);
        setCouponCode(parsed.couponCode);
        setDiscount(parsed.discount);
      }
    } catch (e) {
      console.error('Error loading cart', e);
    } finally {
      setIsLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (isLoaded) {
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(items));
    }
  }, [items, isLoaded]);

  const subtotal = items.reduce((acc, item) => acc + item.price, 0);

  // Dedupe against the latest state (not the render-time `items`), so it is safe when
  // called right after another cart update in the same event.
  const addItem = (item: CartItem) => {
    setItems((prev) => addCartLine(prev, item));
    setIsCartOpen(true);
  };

  // Enrol hand-off: one functional update replaces the cart with this course, the
  // previous course's coupon is dropped, and the side cart stays closed because the
  // caller navigates straight to /checkout.
  const enrollInCourse = (item: CartItem) => {
    setItems((prev) => singleCourseCart(prev, item));
    removeCoupon();
    setIsCartOpen(false);
  };

  const removeItem = (courseId: number | string) => {
    setItems((prev) => prev.filter((i) => i.courseId !== courseId));
  };

  const clearCart = () => {
    setItems([]);
    removeCoupon();
  };

  const isInCart = (courseId: number | string) => {
    return items.some((i) => i.courseId === courseId);
  };

  const applyCoupon = (code: string): boolean => {
    setCouponMessage('Invalid or expired coupon code.');
    return false;
  };

  const removeCoupon = () => {
    setAppliedCoupon(null);
    setCouponCode('');
    setDiscount(0);
    setCouponMessage('');
    localStorage.removeItem(COUPON_STORAGE_KEY);
  };

  const total = Math.max(0, subtotal - discount);

  return (
    <CartContext.Provider
      value={{
        items,
        addItem,
        addToCart: addItem,
        enrollInCourse,
        isHydrated: isLoaded,
        removeItem,
        removeFromCart: removeItem,
        clearCart,
        isInCart,
        isItemInCart: isInCart,
        appliedCoupon,
        coupon: appliedCoupon,
        couponCode,
        discount,
        discountAmount: discount,
        couponMessage,
        applyCoupon,
        removeCoupon,
        subtotal,
        total,
        totalAmount: total,
        isCartOpen,
        setIsCartOpen,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
}
