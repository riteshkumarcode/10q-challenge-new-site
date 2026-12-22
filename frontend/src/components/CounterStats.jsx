import React from 'react';

export default function CounterStats() {
  // Non-numerical value propositions. The previous counters (300,000+ followers,
  // 2,000+ Tier-1 selections, 94% improved, 100% scholarship) had no supporting evidence.
  const stats = [
    {
      id: 1,
      title: "Exam-Focused Learning",
      label: "Preparation organised around the pattern and syllabus of each entrance exam.",
      iconSrc: "/site/assets/img/icons/counter-icon1.svg",
      borderColor: "hover:border-cyan-400",
      textColor: "text-cyan-600"
    },
    {
      id: 2,
      title: "Structured Preparation",
      label: "Subject, chapter and topic-wise courses, so you always know what to study next.",
      iconSrc: "/site/assets/img/icons/counter-icon2.svg",
      borderColor: "hover:border-amber-400",
      textColor: "text-amber-500"
    },
    {
      id: 3,
      title: "Practice Opportunities",
      label: "Exam-style computer-based mock tests with a scorecard after every attempt.",
      iconSrc: "/site/assets/img/icons/counter-icon3.svg",
      borderColor: "hover:border-blue-400",
      textColor: "text-blue-600"
    },
    {
      id: 4,
      title: "Multiple Entrance Exams",
      label: "Learning resources for BITSAT, JEE Main, COMEDK, MET and VITEEE aspirants.",
      iconSrc: "/site/assets/img/icons/counter-icon4.svg",
      borderColor: "hover:border-emerald-400",
      textColor: "text-emerald-600"
    }
  ];

  return (
    <section className="py-20 bg-slate-50 text-slate-900 relative border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          {stats.map((stat) => (
            <div
              key={stat.id}
              className={`bg-white p-8 rounded-3xl border border-slate-200 ${stat.borderColor} shadow-md hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1 flex flex-col justify-between`}
            >
              <div className="p-3.5 bg-slate-50 rounded-2xl w-fit border border-slate-200 mb-6 flex items-center justify-center">
                <img loading="lazy" decoding="async" src={stat.iconSrc} alt="" className="w-8 h-8" />
              </div>
              <div>
                <h3 className={`text-xl sm:text-2xl font-extrabold ${stat.textColor} mb-2 tracking-tight`}>
                  {stat.title}
                </h3>
                <p className="text-slate-600 text-sm font-medium leading-relaxed">
                  {stat.label}
                </p>
              </div>
            </div>
          ))}
        </div>

      </div>
    </section>
  );
}
