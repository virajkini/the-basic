import { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Privacy Policy | Amgel Jodi - GSB Konkani Matrimony',
  description: 'Learn how Amgel Jodi protects your privacy and handles your personal data. Read our comprehensive privacy policy for the GSB Konkani matrimony platform.',
  alternates: {
    canonical: 'https://amgeljodi.com/privacy',
  },
}

export default function PrivacyPolicy() {
  return (
    <main className="min-h-screen bg-white">
      <div className="container mx-auto px-4 py-16 md:py-24">
        <div className="max-w-4xl mx-auto">
          <h1 className="text-4xl md:text-5xl font-heading font-bold text-myColor-900 mb-8">
            Privacy Policy
          </h1>

          <p className="text-myColor-600 mb-8">
            Last updated: December 2026
          </p>

          <div className="prose prose-lg max-w-none text-myColor-700">
            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">1. Introduction</h2>
              <p className="mb-4">
                Welcome to Amgel Jodi. Amgel Jodi is owned and operated by JUST LIFE THINGS, a sole proprietorship registered in India (Udyam: UDYAM-KR-03-0651565) (&quot;we,&quot; &quot;our,&quot; or &quot;us&quot;). We are committed to protecting your privacy and ensuring the security of your personal information. This Privacy Policy explains how we collect, use, disclose, and safeguard your information when you use our GSB Konkani matrimony platform.
              </p>
              <p>
                By using Amgel Jodi, you agree to the collection and use of information in accordance with this policy.
              </p>
            </section>

            <section className="mb-10 rounded-2xl bg-myColor-900 p-6 md:p-8">
              <h2 className="text-2xl font-bold text-white mb-3">Your name and contact details are never shared without your permission</h2>
              <p className="text-myColor-200 leading-relaxed">
                Other members only see your <strong className="text-white">first name</strong>. Your full name, phone number, and email address remain completely hidden until you accept a connection request. Nobody can access your contact details without your explicit consent — not by browsing, not by searching, not in any other way.
              </p>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">2. Information We Collect</h2>

              <h3 className="text-xl font-semibold text-myColor-800 mb-3">2.1 Personal Information</h3>
              <p className="mb-4">When you register on Amgel Jodi, we collect:</p>
              <ul className="list-disc pl-6 mb-4 space-y-2">
                <li>Full name and date of birth</li>
                <li>Contact information (email address, phone number)</li>
                <li>Gender and marital status</li>
                <li>Educational and professional details</li>
                <li>Family information and background</li>
                <li>Physical attributes (height, etc.)</li>
                <li>Photographs you choose to upload</li>
                <li>Preferences for potential matches</li>
                <li>Location information (city, state, country)</li>
                <li>Birth details (date, time and place of birth) if you choose to add them for kundali matching</li>
              </ul>

            </section>

            <section className="mb-10 rounded-2xl border border-myColor-100 bg-myColor-50/80 p-6 md:p-8">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">What &quot;100% manually verified&quot; means in practice</h2>
              <p className="leading-relaxed">
                When we say every profile is manually verified, we mean a human reviewer on the Amgel Jodi team checks your submission—not an automated badge. We place a phone call to the number you provide to confirm you are who you claim to be, that you belong to the GSB Konkani community, and that you are genuinely open to looking for matches (not casual browsing or impersonation).
              </p>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">3. How We Use Your Information</h2>
              <p className="mb-4">We use the collected information to:</p>
              <ul className="list-disc pl-6 mb-4 space-y-2">
                <li>Create and manage your account</li>
                <li>Match you with compatible profiles based on your preferences</li>
                <li>Facilitate communication between members</li>
                <li>Verify your identity and profile authenticity</li>
                <li>Send important notifications about your account and matches</li>
                <li>Send you reminders about pending connection requests and updates about your account by WhatsApp, SMS or push notification</li>
                <li>Improve our services and user experience</li>
                <li>Ensure platform security and prevent fraud</li>
                <li>Comply with legal obligations</li>
              </ul>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">4. Information Sharing</h2>
              <p className="mb-6 text-lg font-semibold leading-snug">
                <span className="text-myColor-600">Your full name and contact details — phone number and email — are </span>
                <span className="text-myColor-500 bg-myColor-50 px-1 rounded">never visible to anyone</span>
                <span className="text-myColor-600"> until you personally accept a connection request. Only your first name is shown on your profile.</span>
              </p>
              <p className="mb-4">We may share your information in the following circumstances:</p>
              <ul className="list-disc pl-6 mb-4 space-y-2">
                <li><strong>With Other Members:</strong> Your profile information is visible to other registered members as part of our matchmaking service.</li>
                <li><strong>For Legal Compliance:</strong> When required by law or to protect our rights and safety.</li>
                <li><strong>With Your Consent:</strong> When you explicitly agree to share information.</li>
              </ul>
              <p className="mb-4">
                We use a small number of trusted service providers to run Amgel Jodi. They process your information only on our behalf and only for the purposes below:
              </p>
              <ul className="list-disc pl-6 mb-4 space-y-2">
                <li><strong>Hosting and storage</strong> (Amazon Web Services, MongoDB Atlas): to store your profile, photos and account data securely.</li>
                <li><strong>SMS</strong> (MSG91): to send one-time passwords (OTP) to your phone number when you log in.</li>
                <li><strong>WhatsApp</strong> (Meta Platforms, through the WhatsApp Business Platform): to send you reminders about pending connection requests and account updates, if you have agreed to receive them. Meta receives your phone number and the content of these messages.</li>
                <li><strong>Push notifications</strong> (Google Firebase Cloud Messaging): to deliver notifications to the Amgel Jodi app.</li>
                <li><strong>Product analytics and security monitoring</strong> (PostHog): to understand how the platform is used so we can improve it. When someone requests a login OTP, we also record the phone number entered and the IP address of the request, to detect and block misuse of our login.</li>
                <li><strong>Kundali matching</strong> (astrology and map services): to calculate horoscope compatibility from the birth details you choose to provide.</li>
              </ul>
              <p>
                We never sell your personal information, and we never share it with third parties for their own advertising or marketing.
              </p>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">4A. WhatsApp and SMS Messages</h2>
              <p className="mb-4">
                If you agree, we will send WhatsApp messages to the phone number on your account. These messages are about your use of Amgel Jodi, for example reminders that a connection request is waiting for your reply, or a notice that a request has closed. They may include the first name, age and city of the member who sent the request, and buttons to view, accept or decline it.
              </p>
              <p className="mb-4">
                We do not send promotional or advertising messages on WhatsApp. Messages come from Amgel Jodi&apos;s official WhatsApp Business number, shown with the name &quot;Amgel Jodi&quot;.
              </p>
              <p>
                You can stop WhatsApp messages at any time by replying <strong>STOP</strong> to any of our messages, by changing your notification settings, or by contacting us. Stopping WhatsApp messages does not affect your account. One-time passwords (OTP) for logging in are always sent by SMS.
              </p>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">5. Data Security</h2>
              <p className="mb-4">
                We implement industry-standard security measures to protect your personal information, including:
              </p>
              <ul className="list-disc pl-6 mb-4 space-y-2">
                <li>Encryption of data in transit and at rest</li>
                <li>Secure authentication mechanisms</li>
                <li>Regular security audits and updates</li>
                <li>Limited access to personal data by authorized personnel only</li>
              </ul>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">6. Your Rights</h2>
              <p className="mb-4">You have the right to:</p>
              <ul className="list-disc pl-6 mb-4 space-y-2">
                <li>Access your personal information</li>
                <li>Correct inaccurate or incomplete data</li>
                <li>Delete your account and associated data</li>
                <li>Opt-out of marketing communications</li>
                <li>Opt-out of WhatsApp and SMS reminders</li>
                <li>Request a copy of your data</li>
                <li>Withdraw consent at any time</li>
              </ul>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">7. Cookies Policy</h2>
              <p className="mb-4">
                We use cookies and similar technologies to enhance your experience on our platform. These help us:
              </p>
              <ul className="list-disc pl-6 mb-4 space-y-2">
                <li>Remember your login preferences</li>
                <li>Understand how you use our service</li>
                <li>Personalize your experience</li>
                <li>Improve our platform performance</li>
              </ul>
              <p>
                You can manage cookie preferences through your browser settings.
              </p>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">8. Children&apos;s Privacy</h2>
              <p>
                Amgel Jodi is intended for users who are 18 years of age or older. We do not knowingly collect personal information from individuals under 18. If we become aware that we have collected data from a minor, we will take steps to delete such information.
              </p>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">9. Changes to This Policy</h2>
              <p>
                We may update this Privacy Policy from time to time. We will notify you of any significant changes by posting the new policy on this page and updating the &quot;Last updated&quot; date. We encourage you to review this policy periodically.
              </p>
            </section>

            <section className="mb-10">
              <h2 className="text-2xl font-bold text-myColor-900 mb-4">10. Contact Us</h2>
              <p className="mb-4">
                If you have any questions about this Privacy Policy or our data practices, please contact us at:
              </p>
              <div className="bg-myColor-50 rounded-xl p-6">
                <p className="mb-2"><strong>Email:</strong> amgeljodi26@gmail.com</p>
                <p className="mb-2"><strong>Operated by:</strong> JUST LIFE THINGS (Udyam: UDYAM-KR-03-0651565)</p>
                <p className="mb-2"><strong>Address:</strong> Karnataka, India</p>
              </div>
            </section>
          </div>
        </div>
      </div>
    </main>
  )
}
