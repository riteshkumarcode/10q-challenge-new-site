'use client';
import React from 'react';
import AnnouncementTicker from '@/components/home/AnnouncementTicker';
import HomepageHero from '@/components/home/HomepageHero';
import StudentVideoTestimonials from '@/components/home/StudentVideoTestimonials';
import FeatureSection from '../components/FeatureCard';
import CategorySection from '../components/CategoryCard';
import VideoShowcase from '../components/VideoShowcase';
import FeaturedCoursesSection from '../components/CourseCard';
import CounterStats from '../components/CounterStats';
import TestimonialSlider from '../components/TestimonialSlider';
import FaqAccordion from '../components/FaqAccordion';
import BlogSection from '../components/BlogCard';

/** @param {Record<string, any>} props */
export default function Home({ courses = [], exams = [], blogs = [], announcements = [], videoTestimonials = [], heroCourses = [] }) {
  return (
    <main className="min-h-screen bg-white text-slate-900">
      <div className="home-top">
        {/* 1. Announcement ticker, directly below the fixed navigation (admin-managed) */}
        <AnnouncementTicker items={announcements} />

        {/* 2. Hero: headline + featured-course carousel (real published courses) */}
        <HomepageHero courses={heroCourses} />
      </div>

      {/* 3. Exam categories */}
      <CategorySection exams={exams} />

      {/* 4. Why choose 10Q Challenge */}
      <FeatureSection />

      {/* 5. Courses & mentorship: "What is 10Q Challenge?" + featured courses */}
      <VideoShowcase />
      <FeaturedCoursesSection courses={courses} limit={6} />

      {/* 6. Value propositions */}
      <CounterStats />

      {/* 7. Written testimonials — renders only when real testimonials exist */}
      <TestimonialSlider />

      {/* 8. FAQ */}
      <FaqAccordion />

      {/* 9. Student video testimonials — approved and active videos only; hidden when there are none */}
      <StudentVideoTestimonials items={videoTestimonials} />

      {/* 10. Latest blogs */}
      <BlogSection blogs={blogs} limit={3} showHeader={true} />
    </main>
  );
}
